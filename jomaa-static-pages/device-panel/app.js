import { ScopeId } from "../../jomaa-home-hub/dist/access/protocol.js";
import haptics from "./haptics.json" with { type: "json" };
import { nodeURL, refreshNodePicker } from "/home/nodes.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import config from "/lights/config.mjs";
import { LightsController, Status } from "/lights/controller.mjs";
import { createLightsGateway } from "/lights/hub-gateway.mjs";
import { lightsView } from "./lights-view.mjs";
const controller = new LightsController({
  gateway: createLightsGateway({
    client: createJsonClient({ route: nodeURL }),
    requestTimeoutSeconds: config.requestTimeoutSeconds,
    refreshPicker: (options) => refreshNodePicker([ScopeId.Lights], options),
  }),
  requests: new RequestScope(),
});

const { canRefreshQuietly } = lightsView(controller, {
  mixed: "Mixed",
  devices: new Map([
    [Status.on, { className: "on", label: "on" }],
    [Status.off, { className: "off", label: "off" }],
    [Status.offline, { className: "offline", label: "not answering" }],
    [Status.pending, { className: "pending", label: "updating" }],
    [Status.unknown, { className: "unknown", label: "unknown" }],
  ]),
});
function quietRefresh() {
  if (canRefreshQuietly()) void controller.refresh(true);
}
let interval;
function start() {
  interval = setInterval(quietRefresh, config.refreshSeconds * 1000);
}
document.addEventListener("visibilitychange", quietRefresh);
window.addEventListener("pagehide", () => clearInterval(interval));
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  start();
  quietRefresh();
});
start();
void controller.refresh();

// Safari supplies haptic feedback for a switch toggle even without navigator.vibrate.
document.addEventListener("click", ({ target }) => {
  if (!(target instanceof Element) || !target.closest("button:enabled")) return;
  navigator.vibrate?.(haptics.tapMilliseconds);
  const trigger = document.createElement("label");
  trigger.hidden = true;
  trigger.setAttribute("aria-hidden", "true");
  const control = Object.assign(document.createElement("input"), {
    type: "checkbox",
  });
  control.toggleAttribute("switch", true);
  trigger.appendChild(control);
  document.head.appendChild(trigger);
  try {
    trigger.click();
  } finally {
    trigger.remove();
  }
});
