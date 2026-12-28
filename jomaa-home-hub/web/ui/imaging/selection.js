export const Panel = Object.freeze({ ready: "ready", loading: "loading", error: "error", unavailable: "unavailable" });
export const BootMode = Object.freeze({ runtime: "runtime", bootloader: "bootsel" });
const wifiFeature = "wifi";
export function usesWifi(panel) {
  return panel.selected.has(wifiFeature);
}

function needsOutput(feature, selection) {
  const alternatives = feature.requiresAny;
  return !!alternatives?.length && alternatives.every((id) => !selection.has(id));
}

/** Only the catalog defines the dependency graph, including alternative output targets. */
export function choose(features, selected, id, checked) {
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const result = new Set(selected);
  const pending = [id];
  while (pending.length) {
    const key = pending.pop();
    const feature = byId.get(key);
    if (!feature || result.has(key) === checked) continue;
    if (checked) {
      result.add(key);
      pending.push(...feature.requires.toReversed());
      continue;
    }
    result.delete(key);
    for (const remaining of result) {
      const candidate = byId.get(remaining);
      if (!candidate) continue;
      if (candidate.requires.includes(key) || (candidate.requiresAny?.includes(key) && needsOutput(candidate, result)))
        pending.push(remaining);
    }
  }
  return result;
}

export function selectedFeatures({ features, selected }) {
  const chosen = [];
  for (const feature of features) {
    if (selected.has(feature.id)) chosen.push(feature);
  }
  return chosen;
}

export function missingFeatureChoice(panel) {
  return panel.features.find((feature) => panel.selected.has(feature.id) && needsOutput(feature, panel.selected));
}

export function canEdit({ panel, submitting, activeRunId }) {
  return panel?.phase === Panel.ready && !submitting && activeRunId === null;
}

export function canFlash(state) {
  if (!canEdit(state)) return false;
  const { panel, targets } = state;
  if (!panel.selected.size || missingFeatureChoice(panel)) return false;
  const device = targets.find((item) => item.id === panel.target.id);
  return device?.available === true;
}

export function flashOptions(panel, password) {
  const features = selectedFeatures(panel).map((feature) => feature.id);
  if (!usesWifi(panel)) return { features, wifi: null };
  const wifi =
    panel.reuseWifi && panel.savedWifi
      ? { ...panel.savedWifi, password: null }
      : { ssid: panel.ssid, password, transport: panel.transport };
  return { features, wifi };
}

export function imageSelection(catalog, installed, run) {
  const features = run?.features ?? installed?.features;
  let selected = new Set();
  for (const feature of catalog.features) {
    if (features ? features.includes(feature.id) : feature.default)
      selected = choose(catalog.features, selected, feature.id, true);
  }
  return {
    phase: Panel.ready,
    selected,
    savedWifi: installed?.wifi ?? null,
    reuseWifi: !!installed?.wifi,
    ssid: installed?.wifi?.ssid ?? "",
    transport: run?.wifiTransport ?? installed?.wifi?.transport ?? catalog.defaultWifiTransport,
  };
}
