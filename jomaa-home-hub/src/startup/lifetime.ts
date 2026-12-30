type Close = () => void | Promise<void>;
export class Lifetime {
  readonly #stack: Close[] = [];
  #closing?: Promise<void>;
  defer(close: Close) {
    if (this.#closing) throw new Error("Runtime is closing");
    this.#stack.push(close);
  }
  own<T extends { close(): void }>(resource: T) {
    this.defer(() => {
      resource.close();
    });
    return resource;
  }
  stop() {
    this.#closing ??= Promise.resolve().then(() => this.#drain());
    return this.#closing;
  }
  async #drain() {
    const failures: unknown[] = [];
    for (let release = this.#stack.pop(); release; release = this.#stack.pop()) {
      try {
        await release();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Runtime cleanup failed");
  }
}
