const devices = "/api/devices",
  matter = "/api/matter";
export const reporterPath = (id) => devices + "/" + encodeURIComponent(id);
export const matterPath = (id) => matter + "/nodes/" + encodeURIComponent(id);
const captures = (id) => reporterPath(id) + "/i2c";
export function healthGateway({ get, post, patch, session }, route) {
  return {
    inventory: (signal) => get(devices, signal),
    session,
    scan: (signal) => get(matter + "/discover", signal),
    pair: ({ instanceName }, code, signal) => post(matter + "/register", { code, instanceName }, signal),
    setGroup: ({ nodeId }, groupId, signal) => patch(matterPath(nodeId) + "/group", { groupId }, signal),
    enroll: (details, signal) => post(devices + "/enroll", details, signal),
    revoke: (id) => post(reporterPath(id) + "/revoke", {}),
    rotate: (id) => post(reporterPath(id) + "/credential", {}),
    setInterval: (id, intervalSeconds, signal) => patch(reporterPath(id), { intervalSeconds }, signal),
    history: (id, limit, cursor, signal) => {
      const query = new URLSearchParams({ limit });
      if (cursor !== null) query.set("before", cursor);
      return get(reporterPath(id) + "/logs?" + query, signal);
    },
    earlier: (id, cursor, signal) => get(captures(id) + "?before=" + encodeURIComponent(cursor), signal),
    listen: (id) => new EventSource(route(captures(id) + "/events")),
  };
}
