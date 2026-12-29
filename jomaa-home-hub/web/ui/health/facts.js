import { revoked } from "../../../dist/health/reporter-state.js";
import { $, element } from "../dom.js";

const none = "—";
const unavailable = "Unavailable";
function duration(seconds) {
  if (seconds === undefined) return none;
  const minutes = Math.floor(seconds / 60),
    hours = Math.floor(minutes / 60),
    days = Math.floor(hours / 24);
  if (days > 0) return days + "d " + (hours % 24) + "h";
  if (hours > 0) return hours + "h " + (minutes % 60) + "m";
  return minutes > 0 ? minutes + "m" : seconds + "s";
}

export function stamp(value) {
  return value === null ? "Awaiting first report" : new Date(value).toLocaleString();
}
function showFacts(container, list, fields) {
  container.hidden = false;
  const entries = Object.entries(fields).map(([name, description]) => {
    const group = element("div");
    group.append(element("dt", name), element("dd", description));
    return group;
  });
  list.replaceChildren(...entries);
}

function membership(device, groups, dirty, saving) {
  const field = $("matter-group");
  const multiple = Object.assign(new Option("Multiple groups", "__multiple__"), { disabled: true });
  const ids = device.groupIds;
  const choices = [new Option("No group", "")];
  if (ids.length > 1) choices.push(multiple);
  const chosen = dirty ? field.value : ids.length > 1 ? multiple.value : (ids[0] ?? "");
  field.replaceChildren(...choices, ...groups.map(({ id, name }) => new Option(name, id)));
  field.value = chosen;
  $("save-matter-group").disabled = field.disabled = saving || !device.lightEndpoints.length;
}

export function presentMatter(device, groups, dirty, saving) {
  const {
    nodeId,
    type,
    assignedType,
    available,
    lastSeen,
    uptimeSeconds,
    uptimeObservedAt,
    vendor,
    product,
    isBridge,
    lightEndpoints,
    capabilities,
  } = device;
  showFacts($("matter-detail"), $("matter-facts"), {
    "Matter node": nodeId,
    "Reported type": type,
    Category: assignedType?.name || type,
    Connection: available ? "Connected" : "Offline",
    "Last seen": lastSeen === null ? "Not seen yet" : stamp(lastSeen),
    "Reported uptime": uptimeSeconds === null ? unavailable : duration(uptimeSeconds),
    "Uptime reported": uptimeObservedAt === null ? unavailable : stamp(uptimeObservedAt),
    Manufacturer: vendor || none,
    Product: product || none,
    Bridge: isBridge ? "Yes" : "No",
    "Lights and plugs": lightEndpoints.length,
    Groups: device.groups.join(", ") || none,
    Capabilities: capabilities.join(", ") || none,
  });
  membership(device, groups, dirty, saving);
}

export function presentReporter(device, dirty) {
  const { id, status, latest, registeredAt, lastSeen, intervalSeconds, capabilities, groups } = device;
  showFacts($("detail"), $("device-facts"), {
    "Device ID": id,
    Status: status,
    Firmware: latest?.firmware || none,
    "IP address": latest?.ip || none,
    "First report": stamp(registeredAt),
    "Last seen": stamp(lastSeen),
    Uptime: duration(latest?.uptimeSeconds),
    Signal: latest?.rssi === undefined ? none : latest.rssi + " dBm",
    "Free heap": latest ? Math.round(latest.freeHeapBytes / 1024) + " KB" : none,
    "Report interval": intervalSeconds + "s",
    Capabilities: capabilities.join(", "),
    Groups: groups.join(", ") || none,
  });
  if (!dirty) $("device-interval").value = intervalSeconds;
  $("revoke").disabled = status === undefined || revoked(device);
}

export function presentGovee({
  id,
  type,
  assignedType,
  capabilities,
  groups,
  statusSource,
  status,
  checkedAt,
  reason,
}) {
  showFacts($("govee-detail"), $("govee-facts"), {
    "Device ID": id,
    Type: type,
    Category: assignedType?.name || type,
    Capabilities: capabilities.join(", ") || none,
    Groups: groups.join(", ") || none,
    "Status source": statusSource,
    Connection: status,
    Checked: stamp(checkedAt),
    Result: reason || "Cloud connection flag received",
  });
}
