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
    return {
      begin: () => {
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
      },
      cancel: () => retire()?.abort(),
    };
  }

  reset() {
    const outstanding = this.#active;
    this.#active = new Set();
    for (const item of outstanding) item.abort();
  }
}
