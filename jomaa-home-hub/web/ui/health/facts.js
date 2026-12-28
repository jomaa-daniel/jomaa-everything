import { $, element as node } from "../dom.js";
function duration(seconds) {
  if (seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}
export function stamp(value) {
  return value === null ? "Awaiting first report" : new Date(value).toLocaleString();
}
export function presentMatter(device, groups, matterGroupDirty, savingGroup) {
  $("matter-detail").hidden = !device;
  if (!device) return;
  $("matter-facts").replaceChildren();
  for (const [label, value] of [
    ["Matter node", device.nodeId],
    ["Reported type", device.type],
    ["Category", device.assignedType?.name || device.type],
    ["Connection", device.available ? "Connected" : "Offline"],
    ["Last seen", device.lastSeen === null ? "Not seen yet" : stamp(device.lastSeen)],
    ["Reported uptime", device.uptimeSeconds === null ? "Unavailable" : duration(device.uptimeSeconds)],
    ["Uptime reported", device.uptimeObservedAt === null ? "Unavailable" : stamp(device.uptimeObservedAt)],
    ["Manufacturer", device.vendor || "—"],
    ["Product", device.product || "—"],
    ["Bridge", device.isBridge ? "Yes" : "No"],
    ["Lights and plugs", device.lightEndpoints.length],
    ["Groups", device.groups.join(", ") || "—"],
    ["Capabilities", device.capabilities.join(", ") || "—"],
  ]) {
    const fact = node("div");
    fact.append(node("dt", label), node("dd", value));
    $("matter-facts").append(fact);
  }
  const selectedGroup = matterGroupDirty
    ? $("matter-group").value
    : device.groupIds.length === 1
      ? device.groupIds[0]
      : device.groupIds.length
        ? "__multiple__"
        : "";
  $("matter-group").replaceChildren();
  const unassigned = node("option", "No group");
  unassigned.value = "";
  $("matter-group").append(unassigned);
  if (device.groupIds.length > 1) {
    const multiple = node("option", "Multiple groups");
    multiple.value = "__multiple__";
    multiple.disabled = true;
    $("matter-group").append(multiple);
  }
  for (const group of groups) {
    const option = node("option", group.name);
    option.value = group.id;
    $("matter-group").append(option);
  }
  $("matter-group").value = selectedGroup;
  $("matter-group").disabled = savingGroup || !device.lightEndpoints.length;
  $("save-matter-group").disabled = savingGroup || !device.lightEndpoints.length;
}

export function presentReporter(device, dirty) {
  $("detail").hidden = !device;
  if (!device) return;
  $("device-facts").replaceChildren();
  for (const [label, value] of [
    ["Device ID", device.id],
    ["Status", device.status],
    ["Firmware", device.latest?.firmware || "—"],
    ["IP address", device.latest?.ip || "—"],
    ["First report", stamp(device.registeredAt)],
    ["Last seen", stamp(device.lastSeen)],
    ["Uptime", duration(device.latest?.uptimeSeconds)],
    ["Signal", device.latest?.rssi === undefined ? "—" : `${device.latest.rssi} dBm`],
    ["Free heap", device.latest ? `${Math.round(device.latest.freeHeapBytes / 1024)} KB` : "—"],
    ["Report interval", `${device.intervalSeconds}s`],
    ["Capabilities", device.capabilities.join(", ")],
    ["Groups", device.groups.join(", ") || "—"],
  ]) {
    const fact = node("div");
    fact.append(node("dt", label), node("dd", value));
    $("device-facts").append(fact);
  }
  if (!dirty) {
    $("device-interval").value = device.intervalSeconds;
  }
  $("revoke").disabled = device.status === "revoked";
}

export function presentGovee(device) {
  $("govee-detail").hidden = !device;
  if (!device) return;
  $("govee-facts").replaceChildren();
  for (const [label, value] of [
    ["Device ID", device.id],
    ["Type", device.type],
    ["Category", device.assignedType?.name || device.type],
    ["Capabilities", device.capabilities.join(", ") || "—"],
    ["Groups", device.groups.join(", ") || "—"],
    ["Status source", device.statusSource],
    ["Connection", device.status],
    ["Checked", stamp(device.checkedAt)],
    ["Result", device.reason || "Cloud connection flag received"],
  ]) {
    const fact = node("div");
    fact.append(node("dt", label), node("dd", value));
    $("govee-facts").append(fact);
  }
}
