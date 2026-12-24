import {Resolver} from 'node:dns';
import {request} from 'node:https';
import {isIP} from 'node:net';

// Use split DNS only for the decision host. Keep the URL hostname for SNI
// and certificate verification. No system DNS fallback or HTTP redirects.
function privateTransport(server) {
  const resolver = new Resolver({timeout:1000,tries:1});
  resolver.setServers([server]);
  function lookup(host, options, callback) {
    resolver.resolve4(host, (error, addresses) => {
      if (error) return callback(error);
      if (addresses.length !== 1) return callback(Error('Expected one decision address.'));
      callback(null, addresses[0], 4);
    });
  }
  return (url, {method, headers, signal, body}) => new Promise((resolve,reject) => {
    const req = request(url, {method, headers, signal, family:4, lookup, agent:false}, res => {
      const chunks = [];
      let length = 0;
      res.on('error', reject);
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 8192) res.destroy(Error('Oversized decision.'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({status:res.statusCode, json:()=>JSON.parse(Buffer.concat(chunks).toString())}));
    });
    req.on('error', reject);
    req.end(body);
  });
}

// The policy endpoint trusts this gateway to authenticate users and check
// ownership. Never forward tool arguments, browser content or user tokens.
export function policyClient(config) {
  if (config.authorization === undefined) return;
  const {endpoint, mode, issuer, subjectClaim, credential, dnsServer} = config.authorization;
  const url = new URL(endpoint);
  const authority = new URL(issuer);
  if (config.strategy !== 'oidc' || !['observe','enforce'].includes(mode) ||
      [url,authority].some(u=>u.protocol!=='https:' || u.username || u.password || u.hash || u.search) ||
      (dnsServer !== undefined && (!isIP(dnsServer) || isIP(url.hostname))) ||
      typeof credential !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(credential) ||
      (issuer === config.issuer ? subjectClaim !== undefined :
        typeof subjectClaim !== 'string' || !/^iam_[a-z0-9_]{1,60}$/.test(subjectClaim)))
    throw Error('Invalid authorization configuration.');

  const send = dnsServer ? privateTransport(dnsServer) : fetch;
  return payload => {
    const subject = payload[subjectClaim ?? 'sub'];
    return async (action, resource='self') => {
      let allowed = false;
      let outcome = 'unavailable';
      try {
        if (typeof subject !== 'string' || !subject || subject.length > 512)
          { outcome = 'missing_identity'; throw Error('Missing identity link.'); }
        const response = await send(url, {method:'POST', redirect:'error',
          signal:AbortSignal.timeout(2000),
          headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
          body:JSON.stringify({issuer,subject,action:'browser:'+action,resource})});
        if (response.status !== 200) throw Error('Decision unavailable.');
        const d = await response.json();
        const now = Date.now();
        allowed = d.allowed === true && d.reason === 'granted' &&
          typeof d.id === 'string' && !!d.id && typeof d.revision === 'string' && !!d.revision &&
          Number.isSafeInteger(d.expires) && d.expires > now && d.expires <= now+5000;
        if (allowed) outcome = 'allow';
        else if (d.allowed === false && typeof d.reason === 'string') outcome = 'deny';
      } catch { /* Missing, malformed and unavailable decisions deny access. */ }
      if (mode === 'observe') console.error('policy observation',action,outcome);
      else if (!allowed) throw Error('Operation not authorized or policy service unavailable.');
    };
  };
}
