/** Owns replaceable requests for one feature. An abort and ownership loss occur together. */
export class RequestScope {
  #active = new Map();

  /** Each operation replaces only its own pending request. */
  operation() {
    const operation = {
      begin: () => this.#begin(operation),
      cancel: () => this.#cancel(operation),
    };
    return operation;
  }

  #begin(key) {
    const controller = new AbortController();
    const previous = this.#active.get(key);
    this.#active.set(key, controller);
    previous?.abort();
    const isCurrent = () => this.#active.get(key) === controller;
    return {
      signal: controller.signal,
      isCurrent,
      finish: () => {
        if (isCurrent()) this.#active.delete(key);
      },
    };
  }

  #cancel(key) {
    const controller = this.#active.get(key);
    this.#active.delete(key);
    controller?.abort();
  }

  reset() {
    const active = this.#active;
    this.#active = new Map();
    for (const controller of active.values()) controller.abort();
  }
}
