const running = new Set(["queued", "running"]);
export function active(run) {
  return running.has(run?.status);
}

export function belongsTo(run, target) {
  return run.targetId === target.id || run.runtimeTargetId === target.id;
}

export function withRun(target, run) {
  if (!belongsTo(run, target)) return target;
  const history = target.history.slice();
  const slot = history.findIndex((entry) => entry.id === run.id);
  const entry = { id: run.id, features: run.features, status: run.status, createdAt: run.createdAt };
  if (slot < 0) history.unshift(entry);
  else history[slot] = entry;
  return { ...target, history };
}

export function updateInventory(state, snapshot, observed) {
  const targets = observed ? snapshot.targets.map((board) => withRun(board, observed)) : snapshot.targets;
  const listed = snapshot.activeRunId === observed?.id ? null : snapshot.activeRunId;
  const activeRunId = state.activeRunId ?? listed;
  const selected = targets.find((board) => board.id === state.panel?.target.id);
  const panel = selected ? { ...state.panel, target: selected } : state.panel;
  return { targets, activeRunId, pollMilliseconds: snapshot.pollMilliseconds, loading: false, panel };
}

export function reportRun(state, run) {
  const targets = state.targets.map((board) => withRun(board, run));
  const activeRunId = active(run) ? run.id : null;
  const panel = state.panel;
  if (!panel || !belongsTo(run, panel.target)) return { targets, activeRunId };
  const target = withRun(panel.target, run);
  const options = active(run)
    ? { selected: new Set(run.features), transport: run.wifiTransport ?? panel.transport }
    : {};
  return { targets, activeRunId, panel: { ...panel, ...options, target, run, pollError: null } };
}

/** One host-wide status read survives changes to the inspected board. */
export class RunMonitor {
  #id = null;
  #cancel;
  #schedule;
  #operation;
  #read;
  #delay;
  #receive;
  #fail;
  constructor({ schedule, requests, read, delay, receive, fail }) {
    this.#schedule = schedule;
    this.#operation = requests.operation();
    this.#read = read;
    this.#delay = delay;
    this.#receive = receive;
    this.#fail = fail;
  }
  watch(id) {
    if (this.#id === id) return;
    this.#id = id;
    this.#cancel?.();
    this.#cancel = undefined;
    this.#operation.cancel();
    if (id !== null) this.#queue(id);
  }
  #queue(id) {
    this.#cancel = this.#schedule(() => {
      this.#cancel = undefined;
      void this.#poll(id);
    }, this.#delay());
  }
  async #poll(id) {
    if (id !== this.#id) return;
    const operation = this.#operation.begin();
    try {
      const result = await this.#read(id, operation.signal);
      if (operation.isCurrent()) this.#receive(result);
    } catch (error) {
      if (operation.isCurrent()) this.#fail(id, error);
    } finally {
      if (operation.isCurrent() && id === this.#id) this.#queue(id);
      operation.finish();
    }
  }
}
