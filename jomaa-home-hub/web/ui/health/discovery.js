import { $, notify } from "../dom.js";
import { renderDiscovered } from "./discovery-view.js";
import { deviceSources } from "../devices/actions.js";

export function bindDiscovery({ gateway, scope, refresh, choose, fail }) {
  const scan = scope.operation(),
    pair = scope.operation();
  const dialog = $("discover-dialog"),
    results = $("scan-results"),
    loading = $("scan-loading"),
    error = $("scan-error"),
    rescan = $("rescan");
  const pairing = $("matter-pair-dialog"),
    code = $("matter-code"),
    progress = $("matter-pair-progress"),
    problem = $("matter-pair-error"),
    back = $("back-to-discovery");
  let delay, timer, selected;
  function stop() {
    clearTimeout(timer);
    scan.cancel();
    results.replaceChildren();
  }
  function scanAgain() {
    if (!dialog.open) return;
    rescan.disabled = true;
    void scan.run(
      gateway.scan,
      ({ devices }) => {
        if (!dialog.open) return;
        renderDiscovered(devices, select);
        error.hidden = true;
        timer = setTimeout(scanAgain, delay);
      },
      (reason) =>
        fail(reason, () => {
          $("scan-status").textContent = "Scan unavailable";
          $("scan-empty").hidden = true;
          error.hidden = false;
          error.textContent = reason.message;
        }),
      () => {
        rescan.disabled = false;
        loading.hidden = true;
      },
    );
  }
  function start() {
    stop();
    if (!dialog.open) dialog.showModal();
    loading.hidden = false;
    error.hidden = $("scan-empty").hidden = true;
    $("scan-status").textContent = "Scanning your network…";
    scanAgain();
  }
  function select(device) {
    if (!dialog.open) return;
    stop();
    dialog.close();
    selected = device;
    code.value = progress.textContent = problem.textContent = "";
    $("matter-pair-name").textContent = device.deviceName || "Matter device";
    pairing.showModal();
    code.focus();
  }
  function busy(value) {
    $("matter-register").disabled = back.disabled = code.disabled = value;
  }
  function reset() {
    selected = undefined;
    code.value = "";
  }
  async function registered({ node }, request) {
    pairing.close();
    notify("Matter device registered.", true);
    try {
      await choose(request, deviceSources.matter.key(node.node_id));
    } catch {
      if (request.isCurrent()) $("notice").textContent = "Matter device registered. Refresh to check its connection.";
    }
  }
  function rejected(reason) {
    return fail(reason, () => {
      progress.textContent = "";
      problem.textContent = reason.message;
      return refresh().catch(() => {});
    });
  }
  $("matter-pair-form").onsubmit = (event) => {
    event.preventDefault();
    if (!pairing.open || !selected || code.disabled) return;
    busy(true);
    progress.textContent = "Pairing and registering… This can take a few minutes.";
    problem.textContent = "";
    void pair.run(
      (signal) => gateway.pair(selected, code.value, signal),
      registered,
      rejected,
      () => {
        code.value = "";
        busy(false);
      },
    );
  };
  $("add").onclick = rescan.onclick = start;
  $("close-discover").onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!dialog.open) stop();
  };
  back.onclick = () => {
    pairing.close();
    start();
  };
  pairing.oncancel = (event) => {
    if (code.disabled) event.preventDefault();
  };
  pairing.onclose = () => {
    if (!pairing.open) reset();
  };
  return {
    configure(settings) {
      delay = settings.discoveryRefreshSeconds * 1000;
    },
    close() {
      stop();
      pair.cancel();
      busy(false);
      reset();
      dialog.close();
      pairing.close();
    },
  };
}
