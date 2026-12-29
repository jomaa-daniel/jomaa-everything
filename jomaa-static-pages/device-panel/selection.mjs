import { roomMembers } from "./decoders.mjs";
const powerOnly = Object.freeze({
  brightness: false,
  colorTemperature: false,
  color: false,
});

const featuresOf = (targets, id) => targets.get(id)?.features ?? powerOnly;

function expand(targets, selected) {
  const visited = new Set();
  const pending = [...selected].reverse();
  const devices = [];
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const target = targets.get(id);
    const members = target && roomMembers(target);
    if (members) pending.push(...members.toReversed());
    else devices.push(id);
  }
  return devices;
}

function deviceIds(targets, id) {
  return expand(targets, [id]);
}
export function selectedDevices({ targets, selected }) {
  return expand(targets, selected);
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

export const Status = Object.freeze({
  offline: Object.freeze({ className: "offline", label: "not answering" }),
  pending: Object.freeze({ className: "pending", label: "updating" }),
  unknown: Object.freeze({ className: "unknown", label: "unknown" }),
  on: Object.freeze({ className: "on", label: "on" }),
  off: Object.freeze({ className: "off", label: "off" }),
});
export function deviceStatus(state, id) {
  if (state.pending.has(id)) return Status.pending;
  if (Object.hasOwn(state.failed, id)) return Status.offline;
  const device = state.devices?.[id];
  return device ? (device.on ? Status.on : Status.off) : Status.unknown;
}

export { featuresOf, deviceIds };
function selectable(targets) {
  const rooms = targets.filter(roomMembers);
  return rooms.length ? rooms : targets;
}
export function roomTabs(targets) {
  return selectable([...targets.values()]).map(({ id, name }) => ({
    key: id,
    name,
    ids: [id],
  }));
}
export function refreshSelection(state, targets) {
  const inventory = new Map(targets.map((target) => [target.id, target]));
  const initial = selectable(targets)[0];
  const selected = state.targetsLoaded
    ? state.selected.filter((id) => inventory.has(id))
    : initial
      ? [initial.id]
      : [];
  return { inventory, selected };
}
