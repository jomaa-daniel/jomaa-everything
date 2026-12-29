import { $, element } from "../dom.js";
import { deviceCount } from "../devices/labels.js";
function result(device, pair, canPair) {
  const { addresses, instanceName, deviceName } = device;
  const available = canPair(device);
  const item = element("li", undefined, "discovered-device");
  const button = element("button", "Pair and register", "primary");
  button.disabled = !available;
  button.onclick = () => pair(device);
  item.append(
    element("strong", deviceName || "Matter device"),
    element("span", addresses.join(", ") || instanceName, "muted network-address"),
    element("span", available ? "Ready to pair" : "Pairing mode is off", "discovery-state"),
    button,
  );
  return item;
}
export function renderDiscovered(devices, pair, canPair) {
  const count = devices.length;
  $("scan-empty").hidden = !!count;
  $("scan-status").textContent = count ? deviceCount(count) + " found · Looking for more…" : "Looking for devices…";
  $("scan-results").replaceChildren(...devices.map((device) => result(device, pair, canPair)));
}
