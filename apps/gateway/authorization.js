// The policy endpoint trusts this gateway to authenticate users and check
// ownership. Never forward tool arguments, browser content or user tokens.
export function policyClient(config) {
  if (config.authorization === undefined) return;
  const {endpoint, mode, issuer, subjectClaim, credential} = config.authorization;
  const url = new URL(endpoint);
  const authority = new URL(issuer);
  if (config.strategy !== 'oidc' || !['observe','enforce'].includes(mode) ||
      [url,authority].some(u=>u.protocol!=='https:' || u.username || u.password || u.hash || u.search) ||
      typeof credential !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(credential) ||
      (issuer === config.issuer ? subjectClaim !== undefined :
        typeof subjectClaim !== 'string' || !/^iam_[a-z0-9_]{1,60}$/.test(subjectClaim)))
    throw Error('Invalid authorization configuration.');

  return payload => {
    const subject = payload[subjectClaim ?? 'sub'];
    return async (action, resource='self') => {
      let allowed = false;
      try {
        if (typeof subject !== 'string' || !subject || subject.length > 512)
          throw Error('Missing identity link.');
        const response = await fetch(url, {method:'POST', redirect:'error',
          signal:AbortSignal.timeout(2000),
          headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
          body:JSON.stringify({issuer,subject,action:'browser:'+action,resource})});
        if (response.status !== 200) throw Error('Decision unavailable.');
        const d = await response.json();
        const now = Date.now();
        allowed = d.allowed === true && d.reason === 'granted' &&
          typeof d.id === 'string' && !!d.id && typeof d.revision === 'string' && !!d.revision &&
          Number.isSafeInteger(d.expires) && d.expires > now && d.expires <= now+5000;
      } catch { /* Missing, malformed and unavailable decisions deny access. */ }
      if (mode === 'observe') console.error('policy observation',action,allowed?'allow':'deny');
      else if (!allowed) throw Error('Operation not authorized or policy service unavailable.');
    };
  };
}
