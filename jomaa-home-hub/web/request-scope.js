/** Each operation has one slot. Remove it before notifying abort listeners. */
export class RequestScope {
  #requests = new Map();

  reset() {
    const retired = this.#requests;
    this.#requests = new Map();
    for (const controller of retired.values()) controller.abort();
  }

  operation() {
    const slot = Symbol();
    const begin = () => {
      const previous = this.#requests.get(slot);
      const controller = new AbortController();
      const isCurrent = () => this.#requests.get(slot) === controller;
      this.#requests.set(slot, controller);
      previous?.abort();
      return {
        signal: controller.signal,
        isCurrent,
        finish: () => {
          if (isCurrent()) this.#requests.delete(slot);
        },
      };
    };
    const cancel = () => {
      const controller = this.#requests.get(slot);
      this.#requests.delete(slot);
      controller?.abort();
    };
    async function run(send, accept, fail, settled) {
      const request = begin();
      try {
        const value = await send(request.signal, request);
        if (!request.isCurrent()) return;
        if (!accept) return value;
        const result = accept(value, request);
        return result?.then ? await result : result;
      } catch (error) {
        if (!request.isCurrent()) return;
        if (!fail) throw error;
        const result = fail(error);
        return result?.then ? await result : result;
      } finally {
        if (request.isCurrent()) {
          request.finish();
          settled?.();
        }
      }
    }
    return { begin, cancel, run };
  }
}
