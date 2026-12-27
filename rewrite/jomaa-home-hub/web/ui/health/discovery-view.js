import { $, element as node } from "../dom.js";
export function renderDiscovered(found, beginPairing) {
  $("scan-results").replaceChildren();
  for (const device of found) {
    const item = node("li", undefined, "discovered-device");
    item.append(node("strong", device.deviceName || "Matter device"));
    item.append(node("span", device.addresses.join(", ") || device.instanceName, "muted network-address"));
    item.append(
      node("span", device.commissioningMode > 0 ? "Ready to pair" : "Pairing mode is off", "discovery-state"),
    );
    const button = node("button", "Pair and register", "primary");
    button.disabled = device.commissioningMode === 0;
    button.addEventListener("click", () => beginPairing(device));
    item.append(button);
    $("scan-results").append(item);
  }
  $("scan-empty").hidden = found.length > 0;
  $("scan-status").textContent = found.length
    ? `${found.length} ${found.length === 1 ? "device" : "devices"} found · Looking for more…`
    : "Looking for devices…";
}
