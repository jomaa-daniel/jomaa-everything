import { isWifiTransport } from "../../../dist/pico-pins.js";
import { FeaturePlan } from "../../../dist/images/feature-plan.js";
export const Panel = Object.freeze({ ready: "ready", loading: "loading", error: "error", unavailable: "unavailable" });
export const BootMode = Object.freeze({ runtime: "runtime", bootloader: "bootsel" });
export const usesWifi = (panel) => panel.selected.usesWifi;
export const selectedFeatures = (panel) => panel.selected.features;
export const missingFeatureChoice = (panel) => panel.selected.missingOutput;

export function canEdit({ panel, submitting, activeRunId }) {
  return panel?.phase === Panel.ready && !submitting && activeRunId === null;
}

export function canFlash(state) {
  if (!canEdit(state)) return false;
  const { panel, targets } = state;
  if (!panel.selected.canFlash) return false;
  if (usesWifi(panel) && !isWifiTransport(panel.reuseWifi ? panel.savedWifi?.transport : panel.transport)) return false;
  const device = targets.find((item) => item.id === panel.target.id);
  return device?.available === true;
}

export function wifiChoice(panel, { ssid, transport, reuseWifi }) {
  return {
    ssid,
    transport: isWifiTransport(transport) ? transport : null,
    reuseWifi: !!panel.savedWifi && reuseWifi === true,
  };
}

export function flashOptions(panel, password) {
  const features = panel.selected.forFlash();
  if (!usesWifi(panel)) return { features, wifi: null };
  const wifi =
    panel.reuseWifi && panel.savedWifi
      ? { ...panel.savedWifi, password: null }
      : { ssid: panel.ssid, password, transport: panel.transport };
  return { features, wifi };
}

export function imageSelection(catalog, installed, run) {
  const prior = run ?? installed;
  if (
    !isWifiTransport(catalog.defaultWifiTransport) ||
    (installed?.wifi != null && !isWifiTransport(installed.wifi.transport)) ||
    (run?.wifiTransport != null && !isWifiTransport(run.wifiTransport))
  )
    throw new Error("Invalid Pico transport");
  const ids = prior
    ? prior.features
    : catalog.features.filter((feature) => feature.default).map((feature) => feature.id);
  const selected = FeaturePlan.restore(catalog.features, ids);
  return {
    phase: Panel.ready,
    selected,
    savedWifi: installed?.wifi ?? null,
    reuseWifi: !!installed?.wifi,
    ssid: installed?.wifi?.ssid ?? "",
    transport: run?.wifiTransport ?? installed?.wifi?.transport ?? catalog.defaultWifiTransport,
  };
}
