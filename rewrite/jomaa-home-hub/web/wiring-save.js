export function pending(configuration) {
  return Boolean(
    configuration &&
    (configuration.appliedRevision !== configuration.revision ||
      JSON.stringify(configuration.reportedWiring) !== JSON.stringify(configuration.wiring)),
  );
}

/** Each Wi-Fi acknowledgement belongs to one installation and revision. */
export class WiringSave {
  #last = null;
  #saved = false;

  reset() {
    this.#last = null;
    this.#saved = false;
  }

  confirmUsb() {
    this.#last = null;
    this.#saved = true;
  }

  observe(configuration) {
    const previous = this.#last;
    this.#last = configuration;
    const sameSave =
      previous &&
      configuration.installId === previous.installId &&
      configuration.revision === previous.revision &&
      JSON.stringify(configuration.wiring) === JSON.stringify(previous.wiring);
    if (!sameSave || pending(configuration)) {
      this.#saved = false;
      return false;
    }
    if (!pending(previous)) return false;
    this.#saved = true;
    return true;
  }

  edited() {
    this.#saved = false;
  }

  get message() {
    if (pending(this.#last)) return "Saving to Pico…";
    return this.#saved ? "Saved" : "";
  }
}
