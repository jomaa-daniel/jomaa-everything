import { configuredWiring } from "./pico-wiring.js";
import { ImageHistory } from "./images/history.js";
import { flashRequest, validatedWiring } from "./images/selection.js";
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
  async start(targetId: string, value: unknown) {
    return this.#usb("Another Pico is being imaged; wait for its results", async () => {
      const { features } = await this.imager.catalog();
      const request = flashRequest(value, features);
      const inventory = await this.imager.discover();
      const board = inventory.find((target) => target.id === targetId);
      if (!board) throw new PicoError(404, "The selected Pico is no longer connected");
      if (!board.available) throw new PicoError(503, board.unavailableReason ?? "The Pico is not accessible");
      return this.#history.begin(board.id, request, this.imager);
    });
  }
  state(targetId: string) {
    return this.#usb("Another USB imaging operation is active; retry after it completes", async () => ({
      snapshot: await this.imager.state(targetId),
    }));
  }
  configure(targetId: string, value: unknown) {
    return this.#usb("Another USB imaging operation is active; wait for it to complete", async () => {
      if (!this.imager.configure) throw new PicoError(503, "USB wiring configuration is unavailable");
      const { wifi, features } = await this.imager.state(targetId);
      const wiring = validatedWiring(() => configuredWiring(value, wifi?.transport ?? null, features));
      return { snapshot: await this.imager.configure(targetId, wiring) };
    });
  }
  async #usb<T>(message: string, run: () => Promise<{ snapshot: T; completion?: Promise<void> }>) {
    if (this.#busy) throw new PicoError(409, message);
    this.#busy = true;
    const release = () => {
      this.#busy = false;
    };
    try {
      const { snapshot, completion } = await run();
      if (completion) void completion.then(release, release);
      else release();
      return snapshot;
    } catch (error) {
      release();
      throw error;
    }
  }
}
