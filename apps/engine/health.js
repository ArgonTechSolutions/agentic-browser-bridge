import {readFileSync} from 'node:fs';

// cgroup v2 in the managed workspace. A cumulative hit isn't a diagnosis.
export function taskCounters() {
  try {
    const read = name => readFileSync('/sys/fs/cgroup/pids.' + name, 'utf8').trim();
    const current = Number(read('current')), limit = read('max');
    const hits = Number(read('events').match(/^max (\d+)$/m)?.[1]);
    if (Number.isFinite(current) && Number.isFinite(hits)) {
      return {current, limit:limit === 'max' ? null : Number(limit), hits};
    }
  } catch { /* Unavailable outside a delegated Linux cgroup. */ }
}

// Approximate the working set without counting cold file cache as pressure.
export function memoryRatio() {
  try {
    const read = name => readFileSync('/sys/fs/cgroup/memory.' + name, 'utf8').trim();
    const limit = Number(read('max'));
    if (!(limit > 0)) return;
    const inactive = Number(read('stat').match(/^inactive_file (\d+)$/m)?.[1]);
    const used = Number(read('current')) - inactive;
    if (Number.isFinite(used)) return Math.max(0, used) / limit;
  } catch { /* No delegated memory controller. */ }
}

// Only inspect direct children of this managed Chromium process. Its Linux
// process titles may be space- or NUL-separated. Never retain command lines.
function zygoteCount(pid) {
  try {
    const children = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim();
    if (!children) return 0;
    return children.split(/\s+/).filter(child =>
      /(?:^|[\s\0])--type=zygote(?:[\s\0]|$)/.test(readFileSync(`/proc/${child}/cmdline`, 'utf8'))
    ).length;
  } catch { /* Optional procfs support or a child exited during sampling. */ }
}

export async function monitorZygotes(cdp) {
  // Optional diagnostics must not hold up wake on an unresponsive CDP.
  const info = await Promise.race([
    cdp.send('SystemInfo.getProcessInfo').catch(() => undefined),
    new Promise(resolve => setTimeout(resolve, 1000).unref())
  ]);
  const pid = info?.processInfo.find(p => p.type === 'browser')?.id;
  const initial = pid && zygoteCount(pid);
  if (!initial) return;
  return () => {
    const current = zygoteCount(pid);
    if (current !== undefined) return {initial, current};
  };
}

export const recovery = 'A tab crashed or failed to open. Save work and close unused tabs. If it persists, finish downloads and restart the workspace with the same profile.';

export class BrowserHealth {
  events = [];
  constructor(control) { this.control = control; }

  record(phase, outcome, tab, started) {
    if (this.control.mode !== 'shared') return;
    const durationMs = started === undefined ? undefined : Math.round(performance.now() - started);
    this.events.push({phase, outcome, tab, durationMs, tasks:this.counters?.()});
    if (this.events.length > 16) this.events.shift();
  }

  status(viewer = false) {
    if (!viewer && this.control.mode !== 'shared') return {};
    const zygotes = this.zygotes?.();
    const tasks = this.counters?.();
    const memory = this.memoryRatio?.();
    // Leave room to open several tabs. A lower clearing threshold prevents
    // short-lived workers from toggling the banner on every status refresh.
    this.highTasks = tasks?.limit > 0 && tasks.current / tasks.limit >= (this.highTasks ? 0.80 : 0.85);
    this.highMemory = memory >= (this.highMemory ? 0.85 : 0.90);
    const pressure = this.highTasks || this.highMemory
      ? 'Browser resources are running low. Close unused tabs before opening more.'
      : undefined;
    const warning = zygotes && zygotes.current < zygotes.initial
      ? 'The browser lost a helper process. New tabs may fail. Save work, finish downloads and restart the workspace with the same profile.'
      : this.warning || pressure;
    if (this.control.mode !== 'shared') return {warning};
    return {tasks, zygotes, warning, events:this.events.slice()};
  }

  reset() {
    this.highTasks = this.highMemory = false;
    this.warning = undefined;
    this.events = [];
  }
}
