export function sameWiring(left, right) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameWiring(left[key], right[key]))
  );
}

export function pending(configuration) {
  return Boolean(
    configuration &&
    (configuration.appliedRevision !== configuration.revision ||
      !sameWiring(configuration.reportedWiring, configuration.wiring)),
  );
}

/** Each Wi-Fi acknowledgement belongs to one installation and revision. */
export class WiringSave {
  #last = null;
  #saved = false;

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
      sameWiring(configuration.wiring, previous.wiring);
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
