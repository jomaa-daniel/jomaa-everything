import { featuresOf, selectedDevices } from "./selection.mjs";

/** A light accepts only the controls it supports. A skipped command leaves its last observation alone. */
class DeviceChange {
  constructor(id, state) {
    this.id = id;
    this.current = state.confirmed?.[id];
    this.controls = featuresOf(state.targets, id);
  }
  command(changes) {
    const { on, color, brightness, colorTemperaturePct } = changes;
    const capabilities = this.controls;
    const off = { on: false };
    if (on === false) return off;
    if (color !== undefined && !capabilities.color) return off;
    if (colorTemperaturePct !== undefined && !capabilities.colorTemperature)
      return off;
    if (brightness === undefined) return changes;
    const tint = color !== undefined || colorTemperaturePct !== undefined;
    if (capabilities.brightness) {
      // Dimming a colored room must not wake a white lamp switched off by a color choice.
      return tint || capabilities.color || this.current?.on ? changes : null;
    }
    if (brightness < 50) return off;
    if (!tint) return null;
    const { brightness: unused, ...supported } = changes;
    return supported;
  }
  project(command) {
    if (!this.current) return;
    const next = { ...this.current };
    if (command.on !== undefined) next.on = command.on;
    if (command.brightness !== undefined) next.brightness = command.brightness;
    if (command.colorTemperaturePct !== undefined)
      next.colorTemperaturePct = command.colorTemperaturePct;
    return next;
  }
}

export class CommandBatch {
  #completion = Promise.withResolvers();
  #commands = [];
  #failed = 0;
  constructor(state, intent) {
    this.intent = intent;
    const pending = new Map();
    const failed = { ...state.failed };
    for (const id of selectedDevices(state)) {
      const device = new DeviceChange(id, state);
      const command = device.command(intent.changes);
      if (!command) continue;
      this.#commands.push({ id, command });
      pending.set(id, device.project(command));
      delete failed[id];
    }
    this.start = { pending, failed, announcement: "Applying…" };
  }
  get done() {
    return this.#completion.promise;
  }
  run(send, complete) {
    const { resolve, reject } = this.#completion;
    Promise.all(this.#commands.map(({ id, command }) => send(id, command)))
      .finally(complete)
      .then(resolve, reject);
    return this.done;
  }
  settle(state, id, error) {
    const pending = new Map(state.pending);
    const projection = pending.get(id);
    pending.delete(id);
    if (error !== null) {
      this.#failed++;
      return { pending, failed: { ...state.failed, [id]: error } };
    }
    if (!projection) return { pending };
    return { pending, confirmed: { ...state.confirmed, [id]: projection } };
  }
  result() {
    if (this.#failed)
      return { announcement: "Done. " + this.#failed + " not answering." };
    const { changes, swatch } = this.intent;
    const patch = { announcement: "Done." };
    if (changes.colorTemperaturePct !== undefined)
      return { ...patch, color: null, swatch: null };
    if (changes.color === undefined) return patch;
    return { ...patch, color: changes.color, swatch };
  }
}

export class QueuedCommand {
  #pending;
  put(intent) {
    if (!this.#pending) this.#pending = { ...Promise.withResolvers(), intent };
    else this.#pending.intent = this.#combine(intent);
    return this.#pending.promise;
  }
  #combine(latest) {
    const { changes, swatch } = this.#pending.intent;
    if (latest.changes.on === false) return latest;
    const carried = { ...changes };
    if (latest.changes.color !== undefined) delete carried.colorTemperaturePct;
    if (latest.changes.colorTemperaturePct !== undefined) delete carried.color;
    return {
      ...latest,
      changes: { ...carried, ...latest.changes },
      swatch: latest.changes.color === undefined ? swatch : latest.swatch,
    };
  }
  take() {
    const next = this.#pending;
    this.#pending = undefined;
    return next;
  }
  clear() {
    this.take()?.resolve();
  }
}
