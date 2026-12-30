import { cloudConnection, CloudConnection, reporterState } from "../../../dist/health/reporter-state.js";
import { CloudLight, MatterDevice, Reporter, DeviceEdit, TypeEdit, RoomEdit } from "../../../dist/layout/protocol.js";
import { reporterPath, matterPath } from "../health/gateway.js";
const management = "/api/manage";
const manage = (access) => access.manage;
const health = (access) => access.health;
const change = (body) => ({ allowed: manage, path: management, method: "POST", body });
const rename = (path, name) => ({ allowed: health, path, method: "PATCH", body: { name } });

export function createDeviceGateway({ session, login, logout, get, request }, prepare) {
  return {
    prepare,
    session,
    login,
    logout,
    catalog: (signal) => get(management, signal),
    save: ({ path, method, body }, signal) => request(path, { method, body, signal }),
  };
}
function reported(profile, device, id) {
  return {
    ...device,
    profile,
    source: profile.source,
    key: profile.key(id),
    reportedType: device.type,
    typeId: device.assignedType?.id ?? null,
  };
}
export const deviceSources = {
  health: {
    ...Reporter,
    label: "Health reporter",
    report(device) {
      return {
        ...reported(this, device, device.id),
        reporterId: device.id,
        status: reporterState(device.status),
        reportedType: this.label,
      };
    },
    canRename: health,
    rename: ({ id }, name) => rename(reporterPath(id), name),
    inspect: (details, device) => details.reporter(device),
  },
  matter: {
    ...MatterDevice,
    label: "Matter",
    report(device) {
      if (typeof device.available !== "boolean") throw new Error("Invalid Matter availability");
      return {
        ...reported(this, device, device.nodeId),
        name: device.label || device.product || "Matter device " + device.nodeId,
        status: device.available ? CloudConnection.Online : CloudConnection.Offline,
      };
    },
    canRename: health,
    rename: ({ nodeId }, name) => rename(matterPath(nodeId) + "/name", name),
    inspect: (details, device) => details.matter(device),
  },
  govee: {
    ...CloudLight,
    label: "Govee",
    report(device) {
      return { ...reported(this, device, device.id), connection: device, status: cloudConnection(device.status) };
    },
    canRename: manage,
    rename: ({ key }, name) => change({ action: DeviceEdit.Rename, key, name }),
    inspect: (details, device) => details.govee(device),
  },
};
export function deviceSource(value) {
  const source = Object.values(deviceSources).find((profile) => profile.source === value);
  if (!source) throw new Error("Unknown device source");
  return source;
}
export function assign({ key, groupIds: current }, groupIds) {
  if (current.length === groupIds.length && current.every((id) => groupIds.includes(id))) return null;
  return change({ action: DeviceEdit.Assign, key, groupIds });
}

function edits({ Create, Rename, Delete }) {
  return {
    create: (name) => change({ action: Create, name }),
    rename: (id, name) => change({ action: Rename, id, name }),
    remove: (id) => change({ action: Delete, id }),
  };
}
export const types = {
  ...edits(TypeEdit),
  name: "type",
  list: (catalog) => catalog.types,
  uses: (item, device) => device.typeId === item.id,
  warning: "Devices will lose this type assignment and use their hardware type.",
};
export const groups = {
  ...edits(RoomEdit),
  name: "group",
  list: (catalog) => catalog.groups,
  uses: (item, device) => device.groupIds.includes(item.id),
  warning: "The room will be removed from Lights and parent groups. Devices will lose this group assignment.",
};
