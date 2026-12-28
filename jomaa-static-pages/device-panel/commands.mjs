import { featuresOf, selectedDevices } from "./selection.mjs";
function deviceCommand(changes, features) {
  if (changes.on === false) return { on: false };
  if (
    (changes.color !== undefined && !features.color) ||
    (changes.colorTemperaturePct !== undefined && !features.colorTemperature) ||
    (changes.brightness !== undefined &&
      !features.brightness &&
      changes.brightness < 50)
  )
    return { on: false };
  if (changes.brightness !== undefined && !features.brightness) {
    const { brightness, ...rest } = changes;
    if (rest.color === undefined && rest.colorTemperaturePct === undefined)
      return null;
    return rest;
  }
  return changes;
}

function applyChanges(state, changes, features) {
  if (!state) return undefined;
  return {
    on: changes.on ?? state.on,
    brightness:
      features.brightness && changes.brightness !== undefined
        ? changes.brightness
        : state.brightness,
    colorTemperaturePct:
      features.colorTemperature && changes.colorTemperaturePct !== undefined
        ? changes.colorTemperaturePct
        : state.colorTemperaturePct,
  };
}

export function planCommands(state, changes) {
  return selectedDevices(state).flatMap((id) => {
    const features = featuresOf(state.targets, id);
    const current = state.confirmed?.[id];
    if (
      changes.brightness !== undefined &&
      changes.color === undefined &&
      changes.colorTemperaturePct === undefined &&
      changes.on !== false &&
      features.brightness &&
      !features.color &&
      current?.on !== true
    )
      return [];
    const command = deviceCommand(changes, features);
    return command
      ? [{ id, command, projected: applyChanges(current, command, features) }]
      : [];
  });
}

function mergeIntents(queued, current) {
  if (current.changes.on === false) return current;
  const changes = { ...queued.changes, ...current.changes };
  if (current.changes.color !== undefined) delete changes.colorTemperaturePct;
  if (current.changes.colorTemperaturePct !== undefined) delete changes.color;
  return {
    ...current,
    changes,
    swatch:
      current.changes.color !== undefined ? current.swatch : queued.swatch,
  };
}

/** The pending intent belongs to the selection where the gesture started. */
export class QueuedCommand {
  #pending;
  put(intent) {
    if (this.#pending)
      this.#pending.intent = mergeIntents(this.#pending.intent, intent);
    else this.#pending = { intent, ...Promise.withResolvers() };
    return this.#pending.promise;
  }
  take() {
    const current = this.#pending;
    this.#pending = undefined;
    return current;
  }
  clear() {
    this.take()?.resolve();
  }
}

export function settling(state, batch, id, reason, projected) {
  const pending = new Map(state.pending);
  pending.delete(id);
  if (reason !== null) {
    batch.failures++;
    return { pending, failed: { ...state.failed, [id]: reason } };
  }
  return projected
    ? { pending, confirmed: { ...state.confirmed, [id]: projected } }
    : { pending };
}

export function completed({ failures, changes, swatch }) {
  if (failures) return { announcement: `Done. ${failures} not answering.` };
  const done = { announcement: "Done." };
  if (changes.colorTemperaturePct !== undefined)
    return { ...done, color: null, swatch: null };
  if (changes.color !== undefined)
    return { ...done, color: changes.color, swatch };
  return done;
}
