import { $, element, group } from "../dom.js";
import { deviceCount } from "../devices/labels.js";

export function renderDiscovered(devices, pair) {
  const count = devices.length;
  $("scan-empty").hidden = !!count;
  $("scan-status").textContent = count ? deviceCount(count) + " found · Looking for more…" : "Looking for devices…";
  const results = $("scan-results");
  const rows = devices.map((device) => {
    const { deviceName, instanceName, addresses, commissioningMode } = device;
    const available = Number.isInteger(commissioningMode) && commissioningMode > 0;
    const button = element("button", "Pair and register", "primary");
    button.disabled = !available;
    button.onclick = () => {
      if (available && results.contains(button)) pair(device);
    };
    return group(
      "li",
      "discovered-device",
      element("strong", deviceName || "Matter device"),
      element("span", addresses.join(", ") || instanceName, "muted network-address"),
      element("span", available ? "Ready to pair" : "Pairing mode is off", "discovery-state"),
      button,
    );
  });
  results.replaceChildren(...rows);
}
