/** Each operation owns its current request. The scope retires all operations together. */
export class RequestScope {
  #active = new Set();

  operation() {
    let active;
    const retire = () => {
      const request = active;
      active = undefined;
      if (request) this.#active.delete(request);
      return request;
    };
    const begin = () => {
      const previous = retire();
      const next = new AbortController();
      active = next;
      this.#active.add(next);
      previous?.abort();
      return {
        signal: next.signal,
        isCurrent: () => this.#active.has(next),
        finish: () => {
          if (active === next) retire();
        },
      };
    };
    return {
      begin,
      cancel: () => retire()?.abort(),
      /** Only the current operation may publish results, handle errors or update busy state. */
      async run(send, accept, fail, settled) {
        const request = begin();
        try {
          const value = await send(request.signal, request);
          if (!request.isCurrent()) return;
          const result = accept ? accept(value, request) : value;
          return result?.then ? await result : result;
        } catch (error) {
          if (!request.isCurrent()) return;
          if (!fail) throw error;
          const result = fail(error);
          return result?.then ? await result : result;
        } finally {
          const current = request.isCurrent();
          request.finish();
          if (current) settled?.();
        }
      },
    };
  }

  reset() {
    const outstanding = this.#active;
    this.#active = new Set();
    for (const item of outstanding) item.abort();
  }
}
