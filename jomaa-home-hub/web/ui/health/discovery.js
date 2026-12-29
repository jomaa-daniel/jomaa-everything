import { $, notify } from "../dom.js";
import { renderDiscovered } from "./discovery-view.js";
import { deviceSources } from "../devices/actions.js";

export function bindDiscovery({ gateway, scope, refresh, choose, fail }) {
  const scan = scope.operation(),
    pair = scope.operation();
  const dialog = $("discover-dialog"),
    pairDialog = $("matter-pair-dialog"),
    code = $("matter-code");
  const rescan = $("rescan"),
    back = $("back-to-discovery"),
    progress = $("matter-pair-progress"),
    problem = $("matter-pair-error");
  let interval, timer, device;
  let candidates = [];
  function stop() {
    clearTimeout(timer);
    scan.cancel();
    candidates = [];
  }
  function start() {
    stop();
    $("scan-results").replaceChildren();
    $("scan-loading").hidden = false;
    $("scan-error").hidden = $("scan-empty").hidden = true;
    $("scan-status").textContent = "Scanning your network…";
    discover();
  }
  function open() {
    dialog.showModal();
    start();
  }
  function discover() {
    if (!dialog.open) return;
    rescan.disabled = true;
    void scan.run(
      (signal) => gateway.scan(signal),
      ({ devices }) => {
        if (!dialog.open) return;
        candidates = devices;
        renderDiscovered(devices, select, canPair);
        $("scan-error").hidden = true;
        timer = setTimeout(discover, interval);
      },
      (error) =>
        fail(error, () => {
          $("scan-status").textContent = "Scan unavailable";
          $("scan-error").textContent = error.message;
          $("scan-error").hidden = false;
          $("scan-empty").hidden = true;
        }),
      () => {
        rescan.disabled = false;
        $("scan-loading").hidden = true;
      },
    );
  }
  function canPair(target) {
    return (
      dialog.open &&
      candidates.includes(target) &&
      Number.isInteger(target.commissioningMode) &&
      target.commissioningMode > 0
    );
  }
  function select(target) {
    if (!canPair(target)) return;
    stop();
    dialog.close();
    device = target;
    code.value = "";
    $("matter-pair-name").textContent = device.deviceName || "Matter device";
    progress.textContent = problem.textContent = "";
    pairDialog.showModal();
    code.focus();
  }
  function busy(value) {
    $("matter-register").disabled = back.disabled = code.disabled = value;
  }
  function reset() {
    device = undefined;
    code.value = "";
  }
  function close() {
    stop();
    pair.cancel();
    busy(false);
    reset();
    dialog.close();
    pairDialog.close();
    $("scan-results").replaceChildren();
  }
  $("add").onclick = open;
  $("close-discover").onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!dialog.open) stop();
  };
  rescan.onclick = start;
  back.onclick = () => {
    if (code.disabled) return;
    pairDialog.close();
    open();
  };
  pairDialog.oncancel = (event) => {
    if (code.disabled) event.preventDefault();
  };
  pairDialog.onclose = () => {
    if (!pairDialog.open) reset();
  };
  $("matter-pair-form").onsubmit = (event) => {
    event.preventDefault();
    if (code.disabled || !device) return;
    busy(true);
    problem.textContent = "";
    progress.textContent = "Pairing and registering… This can take a few minutes.";
    void pair.run(
      (signal) => gateway.pair(device, code.value, signal),
      async ({ node }, request) => {
        pairDialog.close();
        notify("Matter device registered.", true);
        try {
          await choose(request, deviceSources.matter.key(node.node_id));
        } catch {
          if (request.isCurrent())
            $("notice").textContent = "Matter device registered. Refresh to check its connection.";
        }
      },
      (error) =>
        fail(error, () => {
          progress.textContent = "";
          problem.textContent = error.message;
          return refresh().catch(() => {});
        }),
      () => {
        busy(false);
        code.value = "";
      },
    );
  };
  return {
    close,
    configure(settings) {
      interval = settings.discoveryRefreshSeconds * 1000;
    },
  };
}
