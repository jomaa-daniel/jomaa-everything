const powerOnly = Object.freeze({
  brightness: false,
  colorTemperature: false,
  color: false,
});

const featuresOf = (targets, id) => targets.get(id)?.features ?? powerOnly;

function deviceIds(targets, id, seen = new Set()) {
  const target = targets.get(id);
  if (!isRoom(target)) return [id];
  if (seen.has(id)) return [];
  seen.add(id);
  return target.members.flatMap((member) => deviceIds(targets, member, seen));
}

export function selectedDevices({ targets, selected }) {
  return [...new Set(selected.flatMap((id) => deviceIds(targets, id)))];
}

export function describeSelection(state) {
  const chosen = state.selected.flatMap((id) => state.targets.get(id) ?? []);
  if (!chosen.length) return null;
  return {
    name: chosen.map((target) => target.name).join(" + "),
    deviceCount: selectedDevices(state).length,
    features: {
      color: chosen.some((item) => item.features.color),
      brightness: chosen.some((item) => item.features.brightness),
      colorTemperature: chosen.some((item) => item.features.colorTemperature),
    },
  };
}

export function summarize({ devices, targets, failed }) {
  const entries = Object.entries(devices ?? {})
    .filter(([id]) => !Object.hasOwn(failed, id))
    .map(([id, state]) => ({
      state,
      features: featuresOf(targets, id),
    }));
  const pick = (feature, field) => {
    const capable = entries.filter((device) => feature(device.features));
    const lit = capable.filter((device) => device.state.on);
    const values = [
      ...new Set((lit.length ? lit : capable).map(({ state }) => field(state))),
    ];
    return { value: values[0] ?? null, mixed: values.length > 1 };
  };
  return {
    total: entries.length,
    on: entries.filter(({ state }) => state.on).length,
    brightness: pick(
      (f) => f.brightness,
      (s) => s.brightness,
    ),
    temperature: pick(
      (f) => f.colorTemperature,
      (s) => s.colorTemperaturePct,
    ),
  };
}

export function deviceStatus({ pending, failed, devices }, id) {
  if (pending.has(id)) return "pending";
  if (Object.hasOwn(failed, id)) return "offline";
  if (!devices || !Object.hasOwn(devices, id)) return "unknown";
  return devices[id].on ? "on" : "off";
}

export { featuresOf, deviceIds };
const isRoom = (target) => target?.kind === "room";
export function roomTabs(targets) {
  const all = [...targets.values()];
  const rooms = all.filter(isRoom);
  return (rooms.length ? rooms : all).map(({ id, name }) => ({
    key: id,
    name,
    ids: [id],
  }));
}
export function refreshSelection(state, targets) {
  const inventory = new Map(targets.map((target) => [target.id, target]));
  const initial = targets.find(isRoom) ?? targets[0];
  const selected = state.targetsLoaded
    ? state.selected.filter((id) => inventory.has(id))
    : initial
      ? [initial.id]
      : [];
  return { inventory, selected };
}
