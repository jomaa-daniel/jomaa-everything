import { featuresOf, selectedDevices } from "./selection.mjs";
import { reportedFailure, requestFailure, isAuthError } from "./feedback.mjs";

function supported(changes, features, current) {
  const { on, color, brightness, colorTemperaturePct } = changes;
  const tint = color !== undefined;
  const white = colorTemperaturePct !== undefined;
  if (
    on === false ||
    (tint && !features.color) ||
    (white && !features.colorTemperature)
  )
    return { on: false };
  if (brightness === undefined) return changes;
  if (features.brightness)
    return tint || white || features.color || current?.on ? changes : null;
  if (brightness < 50) return { on: false };
  if (!tint && !white) return null;
  const { brightness: unused, ...rest } = changes;
  return rest;
}

function project(current, { on, brightness, colorTemperaturePct }) {
  if (!current) return;
  return {
    ...current,
    on: on ?? current.on,
    brightness: brightness ?? current.brightness,
    colorTemperaturePct: colorTemperaturePct ?? current.colorTemperaturePct,
  };
}

export class CommandBatch {
  #pending = new Map();
  #failed = 0;
  constructor(state, intent) {
    this.intent = intent;
    for (const id of selectedDevices(state)) {
      const current = state.confirmed?.[id];
      const command = supported(
        intent.changes,
        featuresOf(state.targets, id),
        current,
      );
      if (command)
        this.#pending.set(id, {
          command,
          projection: project(current, command),
        });
    }
  }
  preview(devices) {
    for (const [id, { projection }] of this.#pending)
      if (projection) devices[id] = projection;
    return new Set(this.#pending.keys());
  }
  start(failed) {
    const remaining = { ...failed };
    for (const id of this.#pending.keys()) delete remaining[id];
    return { failed: remaining, announcement: "Applying…" };
  }
  run(gateway, apply, deny) {
    return Promise.all(
      Array.from(this.#pending, async ([id, { command, projection }]) => {
        let issue;
        try {
          const failures = await gateway.command(id, command);
          const detail = Object.hasOwn(failures, id)
            ? failures[id]
            : Object.values(failures)[0];
          if (detail !== undefined) issue = reportedFailure(detail);
        } catch (error) {
          if (isAuthError(error)) return deny(error);
          issue = requestFailure(error);
        }
        this.#pending.delete(id);
        if (issue) this.#failed++;
        apply(id, projection, issue);
      }),
    );
  }
  result() {
    if (this.#failed)
      return { announcement: `Done. ${this.#failed} not answering.` };
    const { changes, swatch } = this.intent;
    const patch = { announcement: "Done." };
    if (changes.colorTemperaturePct !== undefined)
      return { ...patch, color: null, swatch: null };
    if (changes.color !== undefined)
      return { ...patch, color: changes.color, swatch };
    return patch;
  }
}

export class QueuedCommand {
  #next;
  put(intent) {
    if (!this.#next) this.#next = { ...Promise.withResolvers(), intent };
    else if (intent.changes.on === false) this.#next.intent = intent;
    else {
      const current = this.#next.intent;
      const { changes } = intent;
      if (changes.colorTemperaturePct !== undefined)
        delete current.changes.color;
      if (changes.color !== undefined) {
        delete current.changes.colorTemperaturePct;
        current.swatch = intent.swatch;
      }
      Object.assign(current.changes, changes);
    }
    return this.#next.promise;
  }
  take() {
    const pending = this.#next;
    this.#next = undefined;
    return pending;
  }
  clear() {
    this.take()?.resolve();
  }
}
