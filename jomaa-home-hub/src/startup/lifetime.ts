type Close = () => void | Promise<void>;

/** Resources register their cleanup immediately after acquisition. */
export class Lifetime {
  readonly #release: Close[] = [];
  #closing: Promise<void> | undefined;
  defer(close: Close) {
    if (this.#closing) throw new Error("Runtime is closing");
    this.#release.push(close);
  }
  own<T extends { close(): void }>(resource: T) {
    this.defer(() => {
      resource.close();
    });
    return resource;
  }
  stop() {
    return (this.#closing ??= Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      for (const release of this.#release.reverse()) {
        try {
          await release();
        } catch (error) {
          failures.push(error);
        }
      }
      this.#release.length = 0;
      if (failures.length) throw new AggregateError(failures, "Runtime cleanup failed");
    }));
  }
}
