import { reporterState } from "../../../dist/health/reporter-state.js";
const devices = "/api/devices";
const matter = "/api/matter";
const reporter = (id) => devices + "/" + encodeURIComponent(id);
export function healthGateway({ get, post, patch, session }, route) {
  return {
    inventory: async (signal) => {
      const snapshot = await get(devices, signal);
      return {
        ...snapshot,
        devices: snapshot.devices.map((device) => ({ ...device, status: reporterState(device.status) })),
      };
    },
    session,
    scan: (signal) => get(matter + "/discover", signal),
    pair: (device, code, signal) => post(matter + "/register", { code, instanceName: device.instanceName }, signal),
    setGroup: (node, groupId, signal) => patch(matter + "/nodes/" + node.nodeId + "/group", { groupId }, signal),
    enroll: (details, signal) => post(devices + "/enroll", details, signal),
    revoke: (id, signal) => post(reporter(id) + "/revoke", {}, signal),
    rotate: (id, signal) => post(reporter(id) + "/credential", {}, signal),
    setInterval: (id, intervalSeconds, signal) => patch(reporter(id), { intervalSeconds }, signal),
    history: (id, limit, cursor, signal) => {
      const query = new URLSearchParams({ limit });
      if (cursor !== null) query.set("before", cursor);
      return get(reporter(id) + "/logs?" + query, signal);
    },
    earlier: (id, cursor, signal) => get(reporter(id) + "/i2c?before=" + encodeURIComponent(cursor), signal),
    listen: (id) => new EventSource(route(reporter(id) + "/i2c/events")),
  };
}
