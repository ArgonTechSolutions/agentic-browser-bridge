import {request} from './local.js';

const preferred = process.env.ABB_DEVICE_ID;
const fallback = process.env.ABB_FALLBACK_DEVICE_ID;

// A disconnected device may still be paired. Never send a task to a newly
// paired device just because it's the only one online.
export function choose(devices) {
  if (!preferred || !fallback) return preferred;
  const primary = devices.find(d=>d.device===preferred);
  if (!primary) return undefined;
  if (primary.online) return preferred;
  return devices.find(d=>d.device===fallback && d.online)?.device;
}

export async function inventory(devices, selected, pinned, signal) {
  const rows = await Promise.all(devices.map(async d=>{
    let state = 'offline';
    if (d.online) {
      state = 'unknown';
      try {
        const result = await request('call',{device:d.device,name:'browser_status',args:{}},signal);
        if (!result.isError) {
          const s = JSON.parse(result.content[0].text);
          if (s.humanLock || s.actionsPaused || s.pausedMs>0) state = 'paused';
          else if (s.workflow) state = 'busy';
          else if (['sleeping','running'].includes(s.phase)) state = s.phase;
        }
      } catch { /* A busy, unavailable or unauthorized browser is not idle. */ }
    }
    return {...d,state};
  }));
  return {preferred:preferred??null,fallback:fallback??null,selected:selected??null,pinned,devices:rows};
}
