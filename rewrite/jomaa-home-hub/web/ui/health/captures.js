import { $ } from "../dom.js";
import { stamp } from "./facts.js";
import { renderCaptures } from "./capture-view.js";

export class Captures {
  #lines = new Map();
  #cursor = null;
  #stream;
  #page;
  #probe;
  #id;
  #limit;
  #paused = false;
  #gateway;
  #fail;
  #denied;
  constructor({ gateway, scope, fail, denied }) {
    this.#gateway = gateway;
    this.#fail = fail;
    this.#denied = denied;
    this.#page = scope.operation();
    this.#probe = scope.operation();
    $("i2c-section").ontoggle = () => {
      if ($("i2c-section").open) this.open();
      else this.stop();
    };
    $("i2c-pause").onclick = () => this.#pause(!this.#paused);
    $("i2c-more").onclick = () => this.#older();
  }
  select(id, limit) {
    this.stop();
    this.#id = id;
    this.#limit = limit;
    this.#lines.clear();
    this.#cursor = null;
    $("i2c-section").open = false;
    this.#pause(false);
    this.#render();
  }
  #render() {
    renderCaptures(this.#lines, this.#cursor);
  }
  #pause(paused) {
    this.#paused = paused;
    $("i2c-pause").textContent = paused ? "Resume" : "Pause";
    if (paused) {
      this.stop();
      $("i2c-status").textContent = "Paused";
    } else this.open();
  }
  stop() {
    this.#page.cancel();
    this.#probe.cancel();
    const stream = this.#stream;
    this.#stream = undefined;
    stream?.close();
    $("i2c-more").disabled = false;
  }
  async #older() {
    if (!this.#id || this.#cursor === null) return;
    if (!this.#paused) this.#pause(true);
    const op = this.#page.begin();
    $("i2c-more").disabled = true;
    try {
      const page = await this.#gateway.earlier(this.#id, this.#cursor, op.signal);
      if (!op.isCurrent()) return;
      for (const entry of page.logs) this.#lines.set(entry.id, entry);
      this.#cursor = page.nextCursor;
      this.#render();
    } catch (error) {
      if (op.isCurrent()) this.#fail(error);
    } finally {
      if (op.isCurrent()) $("i2c-more").disabled = false;
      op.finish();
    }
  }
  async #check() {
    const read = this.#probe.begin();
    try {
      await this.#gateway.session(read.signal);
    } catch (error) {
      if (read.isCurrent()) this.#fail(error);
    } finally {
      read.finish();
    }
  }
  open() {
    if (
      this.#paused ||
      this.#stream ||
      !this.#id ||
      !$("i2c-section").open ||
      $("devices-panel").hidden ||
      !$("device-editor").getClientRects().length
    )
      return;
    this.#page.cancel();
    $("i2c-more").disabled = false;
    $("i2c-status").textContent = "Connecting…";
    const stream = this.#gateway.listen(this.#id);
    this.#stream = stream;
    stream.addEventListener("snapshot", (event) => {
      if (this.#stream !== stream) return;
      const snapshot = JSON.parse(event.data);
      this.#lines = new Map(snapshot.logs.map((entry) => [entry.id, entry]));
      this.#cursor = snapshot.nextCursor;
      $("i2c-status").textContent = "Live · Waiting for captures";
      this.#render();
    });
    stream.addEventListener("capture", (event) => {
      if (this.#stream !== stream) return;
      const entry = JSON.parse(event.data);
      this.#lines.set(entry.id, entry);
      const ids = [...this.#lines.keys()].sort((a, b) => b - a);
      ids.slice(this.#limit).forEach((id) => this.#lines.delete(id));
      if (ids.length >= this.#limit) this.#cursor = ids[this.#limit - 1];
      $("i2c-status").textContent = "Live · Received " + stamp(entry.receivedAt);
      this.#render();
    });
    stream.addEventListener("denied", () => {
      if (this.#stream === stream) this.#denied();
    });
    stream.onerror = () => {
      if (this.#stream !== stream) return;
      $("i2c-status").textContent = "Disconnected · Reconnecting…";
      void this.#check();
    };
  }
}
