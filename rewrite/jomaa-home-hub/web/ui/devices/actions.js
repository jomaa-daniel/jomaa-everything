import { CloudLight, MatterDevice, Reporter, DeviceEdit, TypeEdit, RoomEdit } from "../../../dist/layout/protocol.js";

const management = "/api/manage";
const change = (body) => ({ path: management, method: "POST", body });
const patch = (path, body) => ({ path, method: "PATCH", body });
const reporter = (id) => "/api/devices/" + encodeURIComponent(id);
const matter = (id) => "/api/matter/nodes/" + encodeURIComponent(id);

export function createDeviceGateway(client, prepare) {
  return {
    prepare,
    session: (signal) => client.request("/api/session", { signal }),
    catalog: (signal) => client.request(management, { signal }),
    save: ({ path, method, body }, signal) => client.request(path, { method, body, signal }),
    login: (body, signal) => client.request("/api/login", { method: "POST", body, signal }),
    logout: (signal) => client.request("/api/logout", { method: "POST", body: {}, signal }),
  };
}

export const deviceSources = {
  [Reporter.source]: {
    ...Reporter,
    label: "Health reporter",
    canRename: (access) => access.health,
    rename: (device, name) => patch(reporter(device.id), { name }),
    inspect: (details, device) => details.reporter(device),
  },
  [MatterDevice.source]: {
    ...MatterDevice,
    label: "Matter",
    canRename: (access) => access.health,
    rename: (device, name) => patch(matter(device.nodeId) + "/name", { name }),
    inspect: (details, device) => details.matter(device),
  },
  [CloudLight.source]: {
    ...CloudLight,
    label: "Govee",
    canRename: (access) => access.manage || access.health,
    rename: (device, name) => change({ action: DeviceEdit.Rename, key: device.key, name }),
    inspect: (details, device) => details.govee(device),
  },
};
export function assign(device, groupIds) {
  const previous = new Set(device.groupIds);
  if (groupIds.length === previous.size && groupIds.every((id) => previous.has(id))) return null;
  return change({ action: DeviceEdit.Assign, key: device.key, groupIds });
}

export const types = {
  name: "type",
  list: (catalog) => catalog.types,
  uses: (item, device) => device.typeId === item.id,
  create: (name) => change({ action: TypeEdit.Create, name }),
  rename: (id, name) => change({ action: TypeEdit.Rename, id, name }),
  remove: (id) => change({ action: TypeEdit.Delete, id }),
  warning: "Devices will lose this type assignment and use their hardware type.",
};
export const groups = {
  name: "group",
  list: (catalog) => catalog.groups,
  uses: (item, device) => device.groupIds.includes(item.id),
  create: (name) => change({ action: RoomEdit.Create, name }),
  rename: (id, name) => change({ action: RoomEdit.Rename, id, name }),
  remove: (id) => change({ action: RoomEdit.Delete, id }),
  warning: "The room will be removed from Lights and parent groups. Devices will lose this group assignment.",
};

export function deviceSource(value) {
  if (!Object.hasOwn(deviceSources, value)) throw new Error("Unknown device source");
  return deviceSources[value];
}
