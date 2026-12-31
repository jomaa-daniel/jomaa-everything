import { revoked } from "../../../dist/health/reporter-state.js";
import { $, element, group } from "../dom.js";

const none = "—";
const unavailable = "Unavailable";

function duration(seconds) {
  if (seconds === undefined) return none;
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + (minutes % 60) + "m";
  return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}

export function stamp(value) {
  if (value === null) return "Awaiting first report";
  return new Date(value).toLocaleString();
}

function fact(title, value) {
  return group("div", "", element("dt", title), element("dd", value));
}
const membershipNames = (device) => fact("Groups", device.groups.join(", ") || none);
const category = (device) => fact("Category", device.assignedType?.name || device.type);
const capabilities = (device) => fact("Capabilities", device.capabilities.join(", ") || none);

function membership({ groupIds, lightEndpoints }, groups, dirty, saving) {
  const field = $("matter-group");
  const current = dirty ? field.value : (groupIds[0] ?? "");
  const options = [new Option("No group", "")];
  if (groupIds.length > 1)
    options.push(Object.assign(new Option("Multiple groups", "__multiple__"), { disabled: true }));
  for (const { id, name } of groups) options.push(new Option(name, id));
  field.replaceChildren(...options);
  if (!dirty && groupIds.length > 1) field.selectedIndex = 1;
  else field.value = current;
  $("save-matter-group").disabled = field.disabled = saving || !lightEndpoints.length;
}

export function presentMatter(device, groups, dirty, saving) {
  const { lastSeen, uptimeSeconds, uptimeObservedAt } = device;
  $("matter-facts").replaceChildren(
    fact("Matter node", device.nodeId),
    fact("Reported type", device.type),
    category(device),
    fact("Connection", device.available ? "Connected" : "Offline"),
    fact("Last seen", lastSeen === null ? "Not seen yet" : stamp(lastSeen)),
    fact("Reported uptime", uptimeSeconds === null ? unavailable : duration(uptimeSeconds)),
    fact("Uptime reported", uptimeObservedAt === null ? unavailable : stamp(uptimeObservedAt)),
    fact("Manufacturer", device.vendor || none),
    fact("Product", device.product || none),
    fact("Bridge", device.isBridge ? "Yes" : "No"),
    fact("Lights and plugs", device.lightEndpoints.length),
    membershipNames(device),
    capabilities(device),
  );
  membership(device, groups, dirty, saving);
  $("matter-detail").hidden = false;
}

export function presentReporter(device, dirty) {
  const { latest, intervalSeconds } = device;
  const signal = latest?.rssi === undefined ? none : latest.rssi + " dBm";
  const heap = latest ? Math.round(latest.freeHeapBytes / 1024) + " KB" : none;
  $("device-facts").replaceChildren(
    fact("Device ID", device.id),
    fact("Status", device.status),
    fact("Firmware", latest?.firmware || none),
    fact("IP address", latest?.ip || none),
    fact("First report", stamp(device.registeredAt)),
    fact("Last seen", stamp(device.lastSeen)),
    fact("Uptime", duration(latest?.uptimeSeconds)),
    fact("Signal", signal),
    fact("Free heap", heap),
    fact("Report interval", intervalSeconds + "s"),
    fact("Capabilities", device.capabilities.join(", ")),
    membershipNames(device),
  );
  if (!dirty) $("device-interval").value = intervalSeconds;
  $("revoke").disabled = device.status === undefined || revoked(device);
  $("detail").hidden = false;
}
export function presentGovee(device) {
  $("govee-facts").replaceChildren(
    fact("Device ID", device.id),
    fact("Type", device.type),
    category(device),
    capabilities(device),
    membershipNames(device),
    fact("Status source", device.statusSource),
    fact("Connection", device.status),
    fact("Checked", stamp(device.checkedAt)),
    fact("Result", device.reason || "Cloud connection flag received"),
  );
  $("govee-detail").hidden = false;
}
