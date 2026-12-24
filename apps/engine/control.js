import {readFileSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';

// Sharing is the default. The human can preempt actions or explicitly lock
// the whole workspace, including reads. Never queue an action for later replay.
export class Control {
  mode = 'shared';
  actionsPaused = false;
  previewActions = true;
  lockSource = '';
  reason = '';
  humanRequest = null;
  get waitingForHuman() { return Boolean(this.humanRequest); }
  workflow = false;
  #operation;
  #pausedUntil = 0;
  #drained = [];

  constructor({clock = Date.now, lockFile} = {}) {
    this.clock = clock;
    this.lockFile = lockFile;
    if (lockFile) {
      try {
        const marker = readFileSync(lockFile, 'utf8');
        // Old controllers treat any marker as private. Only an exact
        // view-only marker permits reads, including after a rollback.
        this.mode = marker === 'view-only\n' ? 'shared' : 'human';
        if (this.mode === 'human') this.lockSource = 'restored';
        this.actionsPaused = marker === 'view-only\n' || marker === 'locked-paused\n';
      }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  #persist(mode, paused) {
    if (!this.lockFile) return;
    if (mode === 'shared' && !paused) {
      try { unlinkSync(this.lockFile); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return;
    }
    const marker = mode === 'shared' ? 'view-only' : paused ? 'locked-paused' : 'locked';
    const tmp = this.lockFile + '.tmp';
    writeFileSync(tmp, marker + '\n', {mode:0o600});
    renameSync(tmp, this.lockFile);
  }
  get active() { return Boolean(this.#operation); }
  get writing() { return this.active && !this.#operation.readOnly; }
  get pausedMs() { return Math.max(0, this.#pausedUntil - this.clock()); }
  status() {
    return {mode:this.mode, lockSource:this.lockSource, previewActions:this.previewActions, reason:this.reason, active:this.active, waitingForHuman:this.waitingForHuman,
      humanLock:this.mode === 'human', actionsPaused:this.actionsPaused, writing:this.writing,
      pausedMs:this.pausedMs, workflow:this.workflow};
  }
  assertShared() {
    if (this.mode === 'human') throw Error('Human lock is on. Only the user can unlock the viewer.');
  }
  assertActionsAllowed() {
    this.assertShared();
    if (this.actionsPaused) throw Error('Agent actions paused. View only until the user resumes actions.');
  }
  async setActionsPaused(paused) {
    if (typeof paused !== 'boolean') throw Error('Invalid action pause.');
    if (!paused && this.writing) throw Error('Wait for the interrupted action to finish.');
    this.#persist(this.mode, paused);
    this.actionsPaused = paused;
    if (paused) {
      this.point?.(null);
      if (this.writing) {
        this.#operation.controller.abort(Error('Agent actions paused. Check the page before attempting another action.'));
        await new Promise(resolve => this.#drained.push(resolve));
      }
    }
  }
  userInput() {
    if (this.mode !== 'shared') return;
    this.#pausedUntil = this.clock() + 3000;
    if (this.writing) {
      this.#operation.controller.abort(Error('User intervened. Check the page before attempting another action.'));
    }
    this.point?.(null);
  }

  async run(operation, {readOnly = false, signal: request} = {}) {
    request?.throwIfAborted();
    if (readOnly) this.assertShared();
    else this.assertActionsAllowed();
    if (this.active) throw Error('Browser busy: another tool call is running. Retry after it finishes.');
    if (!readOnly && this.pausedMs) throw Error('User interacting. Observe only until browser_status.pausedMs reaches zero.');
    this.beforeOperation?.(readOnly);
    const controller = new AbortController();
    // Budget ends before the ordinary MCP transport timeout (30 seconds).
    const deadline = setTimeout(() => controller.abort(Error('Operation timed out. Check the page before retrying.')), 25000);
    const signal = request ? AbortSignal.any([controller.signal, request]) : controller.signal;
    this.#operation = {controller, readOnly};
    try {
      const result = await operation(signal);
      signal.throwIfAborted();
      if (!readOnly) {
        this.workflow = true;
        this.humanRequest = null;
      }
      return result;
    } catch (error) {
      // Never return a late snapshot or details from an interrupted action.
      signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(deadline);
      this.#operation = undefined;
      this.afterOperation?.();
      for (const resolve of this.#drained.splice(0)) resolve();
    }
  }

  async takeHuman(reason = 'Human lock enabled.', source = 'viewer') {
    this.mode = 'human';
    this.lockSource = source;
    this.humanRequest = null;
    this.onPrivate?.();
    this.reason = String(reason).slice(0, 500);
    this.workflow = false;
    this.#pausedUntil = 0;
    this.#operation?.controller.abort(Error('Human lock is on. Browser access stopped.'));
    this.point?.(null);
    this.#persist(this.mode, this.actionsPaused);
    if (this.active) await new Promise(resolve => this.#drained.push(resolve));
    return this.status();
  }

  share() {
    if (this.active) throw Error('Wait for the current action to finish before sharing.');
    this.#persist('shared', this.actionsPaused);
    this.mode = 'shared';
    this.reason = '';
    this.lockSource = '';
    this.humanRequest = null;
  }
  release() {
    this.workflow = false;
    this.humanRequest = null;
    this.point?.(null);
    return this.status();
  }
}
