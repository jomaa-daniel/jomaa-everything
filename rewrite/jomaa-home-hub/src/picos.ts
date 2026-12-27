import { configuredWiring, type PicoWiring } from "./pico-wiring.js";
import { ImageHistory } from "./images/history.js";
import { ImageVerification } from "./images/verification.js";
import { flashRequest } from "./images/selection.js";
import { PicoError, type ImageSettings, type PicoImager } from "./images/types.js";

export type { WifiTransport } from "./pico-pins.js";
export * from "./images/types.js";
export { imageSettings, imageConfigFile } from "./images/options.js";
export { ImageCommand } from "./images/command.js";
export { imageEvent } from "./images/events.js";
export { flashRequest };

/** Inspection, configuration and accepted flashes share one owner of the host USB connection. */
export class PicoRuns {
  readonly #history: ImageHistory;
  #busy = false;
  constructor(
    readonly imager: PicoImager,
    readonly settings: ImageSettings,
    file: string | null,
  ) {
    this.#history = new ImageHistory(file, settings.historyLimit);
  }
  get(id: string) {
    return this.#history.get(id);
  }
  async inventory() {
    return this.#history.inventory(await this.imager.discover(), this.settings.pollMilliseconds);
  }
  #acquire(message: string) {
    if (this.#busy) throw new PicoError(409, message);
    this.#busy = true;
  }
  async start(targetId: string, value: unknown) {
    this.#acquire("Another Pico is being imaged; wait for its results");
    try {
      const request = flashRequest(value, (await this.imager.catalog()).features);
      const target = (await this.imager.discover()).find((item) => item.id === targetId);
      if (!target) throw new PicoError(404, "The selected Pico is no longer connected");
      if (!target.available) throw new PicoError(503, target.unavailableReason ?? "The Pico is not accessible");
      const run = this.#history.begin(targetId, request);
      const snapshot = this.get(run.id);
      void new ImageVerification(run, this.#history)
        .flash(this.imager, request)
        .catch(() => {
          run.status = "failed";
          run.message = "Unable to persist the imaging result";
        })
        .finally(() => {
          this.#busy = false;
        });
      return snapshot;
    } catch (error) {
      this.#busy = false;
      throw error;
    }
  }
  async state(targetId: string) {
    this.#acquire("Another USB imaging operation is active; retry after it completes");
    try {
      return await this.imager.state(targetId);
    } finally {
      this.#busy = false;
    }
  }
  async configure(targetId: string, value: unknown) {
    this.#acquire("Another USB imaging operation is active; wait for it to complete");
    try {
      if (!this.imager.configure) throw new PicoError(503, "USB wiring configuration is unavailable");
      const state = await this.imager.state(targetId);
      let wiring: PicoWiring;
      try {
        wiring = configuredWiring(value, state.wifi?.transport ?? null, state.features);
      } catch (error) {
        throw new PicoError(400, error instanceof Error ? error.message : "Invalid wiring");
      }
      return await this.imager.configure(targetId, wiring);
    } finally {
      this.#busy = false;
    }
  }
}
