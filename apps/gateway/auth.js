import {renewableSessions} from './renewal.js';
import {policyClient} from './authorization.js';
import {createHash, randomBytes} from 'node:crypto';
import {createRemoteJWKSet, jwtVerify} from 'jose';

export const digest = token => createHash('sha256').update(token).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
const identity = (...parts) => digest(JSON.stringify(parts));
const invalid = () => { throw Error('Invalid shared gateway auth configuration.'); };
const denied = () => { throw Error('Authentication required.'); };

function https(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) invalid();
  return url;
}

// Only the operator configures endpoints. The client never supplies an issuer,
// subject, ID token or token endpoint to the gateway.
export function sharedAuth(config,{viewer=false}={}) {
  const policy = policyClient(config);
  const sessions = new Map();
  let start, poll, renewal;
  if (config.renewSessions !== undefined &&
      (typeof config.renewSessions !== 'boolean' || config.strategy!=='oidc')) invalid();
  if (config.strategy === 'tokens') {
    if (!Array.isArray(config.accounts) || !config.accounts.length) invalid();
    for (const {id, sha256} of config.accounts) {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
          typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || sessions.has(sha256)) invalid();
      sessions.set(sha256, {owner:identity('tokens',id), until:Infinity});
    }
  } else if (config.strategy === 'oidc') {
    const {issuer, clientId, deviceEndpoint, tokenEndpoint, jwksUri} = config;
    if (typeof clientId !== 'string' || !clientId || https(issuer).search) invalid();
    const device = https(deviceEndpoint), token = https(tokenEndpoint);
    const keys = createRemoteJWKSet(https(jwksUri));
    const pending = new Map();
    let nextStart = 0;
    const post = async (url, fields) => {
      const res = await fetch(url, {method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
        body:new URLSearchParams({client_id:clientId, ...fields})});
      const data = await res.json();
      if (!res.ok && !data.error) denied();
      return data;
    };
    async function verify(idToken) {
      const {payload} = await jwtVerify(idToken, keys, {issuer, audience:clientId,
        algorithms:['RS256','ES256','PS256'], requiredClaims:['sub','iat','exp'],maxTokenAge:'10m'});
      if (typeof payload.sub !== 'string' || !payload.sub ||
          (payload.azp !== undefined && payload.azp !== clientId) ||
          (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)) denied();
      if (payload.exp*1000<=Date.now()) denied();
      return payload;
    }
    const claim=config.authorization?.subjectClaim ?? 'sub';
    function renewed(data,payload) {
      if (typeof data.refresh_token!=='string' || !data.refresh_token ||
          typeof payload[claim]!=='string' || !payload[claim]) denied();
      const now=Date.now();
      return {token:data.refresh_token, check:policy?.(payload),
        owner:identity('oidc',issuer,payload.sub), subject:payload.sub, link:payload[claim],
        renewAt:now+Math.min(300_000,Math.floor((payload.exp*1000-now)*0.8))};
    }
    if (config.renewSessions) {
      const revoke=https(config.revocationEndpoint);
      if (revoke.origin!==token.origin) invalid();
      renewal=renewableSessions({
        sessions, binding:identity(issuer,clientId,token.href,claim,config.authorization?.issuer),
        revoke:async value=>{await fetch(revoke,{method:'POST',redirect:'error',
          signal:AbortSignal.timeout(5000),body:new URLSearchParams({client_id:clientId,
            token:value,token_type_hint:'refresh_token'})});},
        refresh:async value=>{
          const data=await post(token,{grant_type:'refresh_token',refresh_token:value});
          return {error:data.error,verify:async previous=>{
            const payload=await verify(data.id_token);
            if (payload.sub!==previous.subject || payload[claim]!==previous.link) denied();
            return renewed({refresh_token:data.refresh_token ?? value},payload);
          }};
        }
      });
    }
    start = async () => {
      const now = Date.now();
      for (const [key, item] of pending) if (item.until <= now) pending.delete(key);
      for (const [key, item] of sessions) if (item.until <= now) { if (renewal) renewal.remove(key,item); else sessions.delete(key); }
      if (now < nextStart || pending.size >= 64 || sessions.size >= 4096) denied();
      nextStart = now + 1000;
      const data = await post(device, {scope:renewal?'openid offline_access':'openid'});
      if (typeof data.device_code !== 'string' || !data.device_code ||
          !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 ||
          typeof data.user_code !== 'string' || !/^[ -~]{1,128}$/.test(data.user_code)) denied();
      const url = https(data.verification_uri).href;
      const ticket = secret();
      const interval = Number.isSafeInteger(data.interval) && data.interval > 0 ? data.interval : 5;
      pending.set(ticket,{code:data.device_code, interval, next:Date.now()+interval*1000,
        until:now+Math.min(data.expires_in,900)*1000});
      return {ticket, url, code:data.user_code, interval};
    };
    poll = async ({ticket}) => {
      const flow = pending.get(ticket);
      if (!flow || Date.now() >= flow.until || flow.next > Date.now()) denied();
      pending.delete(ticket);
      const data = await post(token, {grant_type:'urn:ietf:params:oauth:grant-type:device_code', device_code:flow.code});
      if (data.error === 'authorization_pending' || data.error === 'slow_down') {
        if (data.error === 'slow_down') flow.interval += 5;
        flow.next = Date.now()+flow.interval*1000;
        pending.set(ticket,flow);
        return {interval:flow.interval};
      }
      if (data.error || !data.id_token) denied();
      const payload=await verify(data.id_token);
      const check = policy?.(payload);
      await check?.('login');
      const credential = secret();
      const until = Date.now()+(viewer?0.5:renewal?30*24:8)*3600_000;
      if (renewal) renewal.create(digest(credential),{...renewed(data,payload),until});
      else sessions.set(digest(credential), {owner:identity('oidc',issuer,payload.sub), until, check});
      return {credential, until};
    };
  } else invalid();

  return async (path, header, body) => {
    if (path === '/login' && start) return {reply:await start()};
    if (path === '/poll' && poll) return {reply:await poll(body)};
    const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header)?.[1];
    if (!credential) denied();
    const hash = digest(credential);
    const session = sessions.get(hash);
    if (!session || Date.now() >= session.until) denied();
    if (path === '/logout' && poll) {
      if (renewal) await renewal.logout(hash,session);
      else sessions.delete(hash);
      return {reply:{signedOut:true}};
    }
    if (renewal) await renewal.ensure(hash,session);
    const check = session.check && (async (...args) => {
      if (renewal) await renewal.ensure(hash,session);
      await session.check(...args);
      if (sessions.get(hash) !== session || session.closing || Date.now() >= session.until) denied();
    });
    return {owner:session.owner, check, until:session.until};
  };
}
