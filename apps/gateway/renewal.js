import {lstatSync, mkdirSync, readdirSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {load, save, stateDir} from '../state.js';

// Only the gateway stores refresh tokens. Filenames use the digest of the
// opaque client credential. One gateway owns this directory and its socket.
export function renewableSessions({binding, refresh, revoke, sessions}) {
  const dir = join(stateDir(),'sessions');
  mkdirSync(dir,{recursive:true,mode:0o700});
  function privatePath(path, directory=false) {
    const s=lstatSync(path);
    if (!(directory?s.isDirectory():s.isFile() && s.nlink===1) ||
        s.uid!==process.getuid() || (s.mode & 0o777)!==(directory?0o700:0o600))
      throw Error('Unsafe gateway session storage.');
  }
  privatePath(dir,true);
  const filename=key=>'sessions/'+key+'.json';
  function persist(key,s) {
    const {subject,link,token,until}=s;
    save(filename(key),{binding,subject,link,token,until});
  }
  function remove(key,s) {
    if (sessions.get(key)!==s) return;
    unlinkSync(join(dir,key+'.json'));
    sessions.delete(key);
  }
  for (const file of readdirSync(dir)) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const key=file.slice(0,-5);
    privatePath(join(dir,file));
    const s=load(filename(key));
    if (s.binding!==binding || !Number.isSafeInteger(s.until) || s.until<=Date.now()) {
      unlinkSync(join(dir,file));
      continue;
    }
    if (!s.subject || typeof s.subject!=='string' || !s.token || typeof s.token!=='string')
      throw Error('Invalid gateway session.');
    // Always get a fresh, verified ID token on the first use after restart.
    sessions.set(key,{...s,renewAt:0});
  }
  async function renew(key,s) {
    const response=await refresh(s.token);
    if (response.error==='invalid_grant') remove(key,s);
    if (response.error) throw Error('Session renewal rejected.');
    const next=await response.verify(s);
    if (sessions.get(key)!==s || Date.now()>=s.until) throw Error('Inactive session.');
    const updated={...s,...next};
    persist(key,updated);
    Object.assign(s,next);
  }
  return {
    create(key,s) { persist(key,s); sessions.set(key,s); },
    remove,
    async logout(key,s) {
      const pending=s.pending;
      s.closing=true;
      if (pending) await pending.catch(()=>{});
      remove(key,s);
      await revoke(s.token).catch(()=>{});
    },
    async ensure(key,s) {
      if (sessions.get(key)!==s || s.closing || Date.now()>=s.until) throw Error('Inactive session.');
      if (Date.now()>=s.renewAt) {
        s.pending ??= renew(key,s).finally(()=>{delete s.pending;});
        await s.pending;
      }
      if (sessions.get(key)!==s || s.closing || Date.now()>=s.until) throw Error('Inactive session.');
    }
  };
}
