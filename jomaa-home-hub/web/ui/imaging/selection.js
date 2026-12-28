export const Panel = Object.freeze({ ready: "ready", loading: "loading", error: "error", unavailable: "unavailable" });
export const BootMode = Object.freeze({ runtime: "runtime", bootloader: "bootsel" });
const wifiFeature = "wifi";
export function usesWifi(panel) {
  return panel.selected.has(wifiFeature);
}

export function choose(features, selected, id, checked) {
  const next = new Set(selected);
  const visit = (key) => {
    const feature = features.find((candidate) => candidate.id === key);
    if (!feature || next.has(key) === checked) return;
    if (checked) {
      next.add(key);
      feature.requires.forEach(visit);
    } else {
      next.delete(key);
      for (const dependent of features) {
        const alternatives = dependent.requiresAny;
        if (
          dependent.requires.includes(key) ||
          (alternatives?.includes(key) && !alternatives.some((id) => next.has(id)))
        )
          visit(dependent.id);
      }
    }
  };
  visit(id);
  return next;
}

export function selectedFeatures(panel) {
  return panel.features.filter((feature) => panel.selected.has(feature.id));
}

export function missingFeatureChoice(panel) {
  return selectedFeatures(panel).find(
    ({ requiresAny }) => requiresAny?.length && !requiresAny.some((id) => panel.selected.has(id)),
  );
}

export function canEdit({ panel, submitting, activeRunId }) {
  return panel?.phase === Panel.ready && !submitting && activeRunId === null;
}

export function canFlash(state) {
  const { panel } = state;
  return (
    canEdit(state) &&
    panel.selected.size > 0 &&
    !missingFeatureChoice(panel) &&
    state.targets.some((target) => target.id === panel.target.id && target.available)
  );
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
