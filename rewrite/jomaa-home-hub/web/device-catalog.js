import { deviceSources, deviceSource } from "./ui/devices/actions.js";

export const emptyFilter = "";
export const emptyFilters = () => ({ capability: null, group: null, status: null });
const options = (values) => (values.length ? values : [emptyFilter]);
const matches = (values, filter) => filter === null || options(values).includes(filter);
const cloud = (device) => ({
  ...device,
  key: deviceSources.govee.key(device.id),
  source: deviceSources.govee.source,
  profile: deviceSources.govee,
  reportedType: device.type,
  connection: device,
});
const matter = (device) => ({
  ...device,
  key: deviceSources.matter.key(device.nodeId),
  source: deviceSources.matter.source,
  profile: deviceSources.matter,
  name: device.label || device.product || `Matter device ${device.nodeId}`,
  reportedType: device.type,
  status: device.available ? "online" : "offline",
});
const reporter = (device) => ({
  ...device,
  key: deviceSources.health.key(device.id),
  reporterId: device.id,
  source: deviceSources.health.source,
  profile: deviceSources.health,
  reportedType: "Health reporter",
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
    const devices = [
      ...result.goveeDevices.map(cloud),
      ...result.matterNodes.map(matter),
      ...result.devices.map(reporter),
    ];
    this.#replace(
      result,
      devices.map((device) => ({ ...device, typeId: device.assignedType?.id ?? null })),
    );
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
    return this.devices.filter(
      (device) =>
        inSearch(device, term) &&
        matches(device.capabilities, filters.capability) &&
        matches(device.groups, filters.group) &&
        (filters.status === null || device.status === filters.status),
    );
  }
  filterChoices() {
    return {
      capability: this.devices.flatMap((device) => options(device.capabilities)),
      group: this.devices.flatMap((device) => options(device.groups)),
      status: this.devices.flatMap((device) => (device.status ? [device.status] : [])),
    };
  }
  status(key) {
    return this.find(key)?.status;
  }
  statusDetail(key) {
    return this.find(key)?.connection;
  }
  statusCounts() {
    const counts = new Map();
    for (const { status } of this.devices) if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
    return counts;
  }
}
