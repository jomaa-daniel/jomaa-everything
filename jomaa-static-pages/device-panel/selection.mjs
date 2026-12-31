import { roomMembers } from "./decoders.mjs";
const powerOnly = Object.freeze({
  brightness: false,
  colorTemperature: false,
  color: false,
});

const featuresOf = (targets, id) => targets.get(id)?.features ?? powerOnly;

export function selectedDevices({ targets, selected }) {
  const seen = new Set(),
    devices = [];
  function visit(id) {
    if (seen.has(id)) return;
    seen.add(id);
    const target = targets.get(id);
    const members = target && roomMembers(target);
    if (members) members.forEach(visit);
    else devices.push(id);
  }
  selected.forEach(visit);
  return devices;
}
function deviceIds(targets, id) {
  return selectedDevices({ targets, selected: [id] });
}

export function describeSelection(state) {
  const features = { ...powerOnly };
  const names = [];
  for (const id of state.selected) {
    const target = state.targets.get(id);
    if (!target) continue;
    names.push(target.name);
    features.color ||= target.features.color;
    features.brightness ||= target.features.brightness;
    features.colorTemperature ||= target.features.colorTemperature;
  }
  if (!names.length) return null;
  return {
    name: names.join(" + "),
    features,
    deviceCount: selectedDevices(state).length,
  };
}

function reading() {
  const all = new Set(),
    lit = new Set();
  return {
    add(on, value) {
      all.add(value);
      if (on) lit.add(value);
    },
    result() {
      const values = lit.size ? lit : all;
      return {
        value: values.values().next().value ?? null,
        mixed: values.size > 1,
      };
    },
  };
}

export function summarize({ devices, targets, failed }) {
  let total = 0,
    on = 0;
  const brightness = reading(),
    temperature = reading();
  for (const [id, state] of Object.entries(devices ?? {})) {
    if (Object.hasOwn(failed, id)) continue;
    total++;
    if (state.on) on++;
    const features = featuresOf(targets, id);
    if (features.brightness) brightness.add(state.on, state.brightness);
    if (features.colorTemperature)
      temperature.add(state.on, state.colorTemperaturePct);
  }
  return {
    total,
    on,
    brightness: brightness.result(),
    temperature: temperature.result(),
  };
}
export const Status = Object.freeze({
  offline: Symbol(),
  pending: Symbol(),
  unknown: Symbol(),
  on: Symbol(),
  off: Symbol(),
});

export function deviceStatus({ pending, failed, devices }, id) {
  if (pending.has(id)) return Status.pending;
  if (Object.hasOwn(failed, id)) return Status.offline;
  if (!devices?.[id]) return Status.unknown;
  return devices[id].on ? Status.on : Status.off;
}
export { featuresOf, deviceIds };
export function roomTabs(targets) {
  const items = [...targets.values()];
  const rooms = items.filter(roomMembers);
  const choices = rooms.length ? rooms : items;
  return choices.map((item) => ({
    key: item.id,
    name: item.name,
    ids: [item.id],
  }));
}
export function refreshSelection({ targetsLoaded, selected }, targets) {
  const inventory = new Map(targets.map((item) => [item.id, item]));
  const ids = targetsLoaded
    ? selected.filter((id) => inventory.has(id))
    : (roomTabs(inventory)[0]?.ids ?? []);
  return { inventory, selected: ids };
}
