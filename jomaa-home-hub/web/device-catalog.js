import { cloudConnection, CloudConnection, reporterState } from "../dist/health/reporter-state.js";
import { deviceSources, deviceSource } from "./ui/devices/actions.js";

export const emptyFilter = Symbol();
export const emptyFilters = () => ({ capability: null, group: null, status: null });
const options = (values) => (values.length ? values : [emptyFilter]);
const facets = {
  capability: (device) => options(device.capabilities),
  group: (device) => options(device.groups),
  status: (device) => (device.status ? [device.status] : []),
};

function reported(profile, device, id, details) {
  return {
    ...device,
    key: profile.key(id),
    source: profile.source,
    profile,
    reportedType: device.type,
    typeId: device.assignedType?.id ?? null,
    ...details,
  };
}
const cloud = (device) =>
  reported(deviceSources.govee, device, device.id, { connection: device, status: cloudConnection(device.status) });
const matter = (device) => {
  if (typeof device.available !== "boolean") throw new Error("Invalid Matter availability");
  return reported(deviceSources.matter, device, device.nodeId, {
    name: device.label || device.product || `Matter device ${device.nodeId}`,
    status: device.available ? CloudConnection.Online : CloudConnection.Offline,
  });
};
const reporter = (device) =>
  reported(deviceSources.health, device, device.id, {
    reporterId: device.id,
    status: reporterState(device.status),
    reportedType: deviceSources.health.label,
  });
const inSearch = (device, term) =>
  [
    device.name,
    device.key,
    device.source,
    device.reportedType,
    device.assignedType?.name ?? "",
    ...device.groups,
    ...device.capabilities,
  ]
    .join(" ")
    .toLowerCase()
    .includes(term);

export class DeviceCatalog {
  types = [];
  groups = [];
  devices = [];
  matterConnected;
  #inventory = new Map();
  #replace(result, devices) {
    this.groups = result.groups;
    this.matterConnected = result.matterConnected;
    this.devices = devices;
    this.#inventory = new Map(devices.map((device) => [device.key, device]));
  }
  load(result) {
    this.types = result.types;
    const assigned = new Map(this.types.map((type) => [type.id, type]));
    this.#replace(
      result,
      result.devices.map((device) => ({
        ...device,
        profile: deviceSource(device.source),
        groups: result.groups.filter((group) => device.groupIds.includes(group.id)).map((group) => group.name),
        assignedType: assigned.get(device.typeId) ?? null,
      })),
    );
  }
  loadHealth(result) {
    this.#replace(result, [
      ...result.goveeDevices.map(cloud),
      ...result.matterNodes.map(matter),
      ...result.devices.map(reporter),
    ]);
  }
  clearHealth() {
    this.#replace(
      this,
      this.devices.map(({ status, connection, ...device }) => device),
    );
  }
  find(key) {
    return this.#inventory.get(key);
  }
  visible(search, filters) {
    const term = search.toLowerCase();
    const active = Object.entries(facets).filter(([field]) => filters[field] !== null);
    return this.devices.filter(
      (device) => inSearch(device, term) && active.every(([field, values]) => values(device).includes(filters[field])),
    );
  }
  filterChoices() {
    return Object.fromEntries(Object.entries(facets).map(([field, values]) => [field, this.devices.flatMap(values)]));
  }
  statusCounts() {
    const counts = new Map();
    for (const { status } of this.devices) if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
    return counts;
  }
}
