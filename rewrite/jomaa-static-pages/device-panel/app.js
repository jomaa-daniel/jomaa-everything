import haptics from "./haptics.json" with { type: "json" };
import { nodeURL, refreshNodePicker } from "/home/nodes.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import config from "/lights/config.mjs";
import { LightsController } from "/lights/controller.mjs";
import { createLightsGateway } from "/lights/hub-gateway.mjs";
import { lightsView } from "./lights-view.mjs";
const controller = new LightsController({
  gateway: createLightsGateway({
    client: createJsonClient({ route: nodeURL }),
    requestTimeoutSeconds: config.requestTimeoutSeconds,
    refreshPicker: (options) => refreshNodePicker(["lights"], options),
  }),
  requests: new RequestScope(),
});

const labels = {
  mixed: "Mixed",
  devices: {
    on: "on",
    off: "off",
    offline: "not answering",
    pending: "updating",
    unknown: "unknown",
  },
};
const { canRefreshQuietly } = lightsView(controller, labels);
function quietRefresh() {
  if (canRefreshQuietly()) void controller.refresh(true);
}
let interval;
function poll() {
  clearInterval(interval);
  interval = setInterval(quietRefresh, config.refreshSeconds * 1000);
}
document.addEventListener("visibilitychange", quietRefresh);
window.addEventListener("pagehide", () => clearInterval(interval));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    poll();
    quietRefresh();
  }
});
poll();
void controller.refresh();

/**
 * A light tap of haptic feedback. Browsers with the Vibration API vibrate
 * briefly. Safari on iOS ticks when a switch control toggles, so a hidden
 * switch is created, toggled and removed on every tap.
 */
function haptic() {
  if (typeof navigator.vibrate === "function")
    navigator.vibrate(haptics.tapMilliseconds);
  const label = document.createElement("label");
  label.setAttribute("aria-hidden", "true");
  label.style.display = "none";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  label.append(input);
  document.head.append(label);
  label.click();
  label.remove();
}

document.addEventListener("click", (event) => {
  const button =
    event.target instanceof Element ? event.target.closest("button") : null;
  if (button && !button.disabled) haptic();
});
