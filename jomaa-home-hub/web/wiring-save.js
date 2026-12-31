export function sameWiring(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const fields = Object.keys(a);
  if (fields.length !== Object.keys(b).length) return false;
  for (const field of fields) if (!Object.hasOwn(b, field) || !sameWiring(a[field], b[field])) return false;
  return true;
}

export function pending(configuration) {
  if (!configuration) return false;
  const { appliedRevision, revision, reportedWiring, wiring } = configuration;
  return revision !== appliedRevision || !sameWiring(wiring, reportedWiring);
}

// Only a transition from a queued write to its matching report acknowledges a Wi-Fi save.
export class WiringSave {
  #receipt;
  confirmUsb() {
    this.#receipt = { waiting: false };
  }
  observe(configuration) {
    if (pending(configuration)) {
      this.#receipt = { waiting: true, configuration };
      return false;
    }
    const expected = this.#receipt?.configuration;
    if (
      !expected ||
      expected.installId !== configuration.installId ||
      expected.revision !== configuration.revision ||
      !sameWiring(expected.wiring, configuration.wiring)
    ) {
      this.#receipt = undefined;
      return false;
    }
    const acknowledged = this.#receipt.waiting;
    this.#receipt.waiting = false;
    return acknowledged;
  }
  edited() {
    if (!this.#receipt?.waiting) this.#receipt = undefined;
  }
  get message() {
    if (!this.#receipt) return "";
    return this.#receipt.waiting ? "Saving to Pico…" : "Saved";
  }
}
