import { isWifiTransport } from "../../../dist/pico-pins.js";
import { FeaturePlan } from "../../../dist/images/feature-plan.js";
export const Panel = Object.freeze({ ready: "ready", loading: "loading", error: "error", unavailable: "unavailable" });
export const BootMode = Object.freeze({ runtime: "runtime", bootloader: "bootsel" });
export const usesWifi = (panel) => panel.selected.usesWifi;
export const selectedFeatures = (panel) => panel.selected.features;
export const missingFeatureChoice = (panel) => panel.selected.missingOutput;

export function canEdit(state) {
  return !state.submitting && state.activeRunId === null && state.panel?.phase === Panel.ready;
}

function network(panel, password) {
  if (!usesWifi(panel)) return null;
  if (panel.reuseWifi && panel.savedWifi) return { ...panel.savedWifi, password: null };
  const { ssid, transport } = panel;
  return { ssid, transport, password };
}

export function canFlash(state) {
  const { panel, targets } = state;
  if (!canEdit(state) || !panel.selected.canFlash) return false;
  const wifi = network(panel);
  if (wifi && (!isWifiTransport(wifi.transport) || (panel.reuseWifi && !panel.savedWifi))) return false;
  return targets.find((board) => board.id === panel.target.id)?.available === true;
}
export function flashOptions(panel, password) {
  return { features: panel.selected.forFlash(), wifi: network(panel, password) };
}
export function wifiChoice({ savedWifi }, choice) {
  const radio = choice.transport;
  return {
    ssid: choice.ssid,
    reuseWifi: choice.reuseWifi === true && !!savedWifi,
    transport: isWifiTransport(radio) ? radio : null,
  };
}

function radio(value) {
  if (!isWifiTransport(value)) throw new Error("Invalid Pico transport");
  return value;
}
export function imageSelection({ features, defaultWifiTransport }, installed, run) {
  const savedWifi = installed?.wifi ?? null;
  let transport = radio(defaultWifiTransport);
  if (savedWifi !== null) transport = radio(savedWifi.transport);
  if (run?.wifiTransport != null) transport = radio(run.wifiTransport);
  const image = run ?? installed;
  const ids = image ? image.features : features.flatMap((item) => (item.default ? [item.id] : []));
  return {
    phase: Panel.ready,
    selected: FeaturePlan.restore(features, ids),
    ssid: savedWifi?.ssid ?? "",
    transport,
    savedWifi,
    reuseWifi: !!savedWifi,
  };
}
