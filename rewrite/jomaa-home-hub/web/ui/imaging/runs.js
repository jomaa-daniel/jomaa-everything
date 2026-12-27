const running = new Set(["queued", "running"]);
export function active(run) {
  return running.has(run?.status);
}

export function belongsTo(run, target) {
  return run.targetId === target.id || run.runtimeTargetId === target.id;
}

export function withRun(target, run) {
  if (!belongsTo(run, target)) return target;
  const { id, createdAt, status, features } = run;
  const entry = { id, createdAt, status, features };
  const history = target.history.some((previous) => previous.id === id)
    ? target.history.map((previous) => (previous.id === id ? entry : previous))
    : [entry, ...target.history];
  return { ...target, history };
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
