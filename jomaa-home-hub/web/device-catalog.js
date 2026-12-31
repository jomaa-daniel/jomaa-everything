import { deviceSources, deviceSource } from "./ui/devices/actions.js";

export const emptyFilter = Symbol();
export const emptyFilters = () => ({ capability: null, group: null, status: null });
const options = (values) => (values.length ? values : [emptyFilter]);

function inSearch({ name, key, source, reportedType, assignedType, groups, capabilities }, term) {
  const fields = [name, key, source, reportedType, assignedType?.name, ...groups, ...capabilities];
  return fields.join(" ").toLowerCase().includes(term);
}

export class DeviceCatalog {
  types = [];
  groups = [];
  devices = [];
  matterConnected;

  load({ types, groups, matterConnected, devices }) {
    const byId = new Map(types.map((type) => [type.id, type]));
    const rows = devices.map((device) => ({
      ...device,
      profile: deviceSource(device.source),
      groups: groups.filter((group) => device.groupIds.includes(group.id)).map((group) => group.name),
      assignedType: byId.get(device.typeId) ?? null,
    }));
    Object.assign(this, { types, groups, matterConnected, devices: rows });
  }
  loadHealth({ groups, matterConnected, goveeDevices, matterNodes, devices }) {
    const rows = [
      ...goveeDevices.map((device) => deviceSources.govee.report(device)),
      ...matterNodes.map((device) => deviceSources.matter.report(device)),
      ...devices.map((device) => deviceSources.health.report(device)),
    ];
    Object.assign(this, { groups, matterConnected, devices: rows });
  }
  clearHealth() {
    this.devices = this.devices.map(({ status, connection, ...device }) => device);
  }
  find(key) {
    return this.devices.find((device) => device.key === key);
  }
  visible(search, { capability, group, status }) {
    const term = search.toLowerCase();
    return this.devices.filter(
      (device) =>
        (status === null || status === device.status) &&
        (group === null || options(device.groups).includes(group)) &&
        (capability === null || options(device.capabilities).includes(capability)) &&
        (!term || inSearch(device, term)),
    );
  }
  filterChoices() {
    return {
      capability: this.devices.flatMap((device) => options(device.capabilities)),
      group: this.devices.flatMap((device) => options(device.groups)),
      status: this.devices.flatMap((device) => (device.status ? [device.status] : [])),
    };
  }
  statusCounts() {
    const counts = new Map();
    for (const { status } of this.devices) if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
    return counts;
  }
}
