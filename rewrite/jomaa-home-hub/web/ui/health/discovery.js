import { $, notify } from "../dom.js";
import { renderDiscovered } from "./discovery-view.js";
import { deviceSources } from "../devices/actions.js";

export class Discovery {
  #gateway;
  #scan;
  #pair;
  #interval;
  #refresh;
  #select;
  #denied;
  #timer;
  #target;
  #pairing = false;
  constructor({ gateway, scope, refresh, select, denied }) {
    this.#gateway = gateway;
    this.#scan = scope.operation();
    this.#pair = scope.operation();
    this.#refresh = refresh;
    this.#select = select;
    this.#denied = denied;
    $("add").onclick = () => this.#open();
    $("close-discover").onclick = () => $("discover-dialog").close();
    $("discover-dialog").onclose = () => {
      if (!$("discover-dialog").open) this.#stop();
    };
    $("rescan").onclick = () => this.#start();
    $("back-to-discovery").onclick = () => {
      if (this.#pairing) return;
      $("matter-pair-dialog").close();
      this.#open();
    };
    $("matter-pair-dialog").oncancel = (event) => {
      if (this.#pairing) event.preventDefault();
    };
    $("matter-pair-dialog").onclose = () => {
      if ($("matter-pair-dialog").open) return;
      this.#target = undefined;
      $("matter-code").value = "";
    };
    $("matter-pair-form").onsubmit = (event) => {
      event.preventDefault();
      void this.#submit();
    };
  }
  configure(settings) {
    this.#interval = settings.discoveryRefreshSeconds * 1000;
  }
  #stop() {
    clearTimeout(this.#timer);
    this.#scan.cancel();
  }
  close() {
    this.#stop();
    this.#pair.cancel();
    this.#busy(false);
    this.#target = undefined;
    $("discover-dialog").close();
    $("matter-pair-dialog").close();
    $("matter-code").value = "";
    $("scan-results").replaceChildren();
  }
  #open() {
    $("discover-dialog").showModal();
    this.#start();
  }
  #start() {
    this.#stop();
    $("scan-results").replaceChildren();
    $("scan-loading").hidden = false;
    $("scan-error").hidden = $("scan-empty").hidden = true;
    $("scan-status").textContent = "Scanning your network…";
    void this.#discover();
  }
  async #discover() {
    if (!$("discover-dialog").open) return;
    const scan = this.#scan.begin();
    $("rescan").disabled = true;
    try {
      const result = await this.#gateway.scan(scan.signal);
      if (!scan.isCurrent() || !$("discover-dialog").open) return;
      renderDiscovered(result.devices, (device) => this.#choose(device));
      $("scan-error").hidden = true;
      this.#timer = setTimeout(() => this.#discover(), this.#interval);
    } catch (error) {
      if (!scan.isCurrent()) return;
      if (error.status === 401 || error.status === 403) return this.#denied();
      $("scan-status").textContent = "Scan unavailable";
      $("scan-error").textContent = error.message;
      $("scan-error").hidden = false;
      $("scan-empty").hidden = true;
    } finally {
      if (scan.isCurrent()) {
        $("rescan").disabled = false;
        $("scan-loading").hidden = true;
      }
      scan.finish();
    }
  }
  #choose(device) {
    this.#stop();
    $("discover-dialog").close();
    this.#target = device;
    $("matter-code").value = "";
    $("matter-pair-name").textContent = device.deviceName || "Matter device";
    $("matter-pair-progress").textContent = $("matter-pair-error").textContent = "";
    $("matter-pair-dialog").showModal();
    $("matter-code").focus();
  }
  #busy(value) {
    this.#pairing = value;
    $("matter-register").disabled = $("back-to-discovery").disabled = $("matter-code").disabled = value;
  }
  async #submit() {
    if (this.#pairing || !this.#target) return;
    const operation = this.#pair.begin();
    this.#busy(true);
    $("matter-pair-error").textContent = "";
    $("matter-pair-progress").textContent = "Pairing and registering… This can take a few minutes.";
    try {
      const { node } = await this.#gateway.pair(this.#target, $("matter-code").value);
      if (!operation.isCurrent()) return;
      $("matter-pair-dialog").close();
      notify("Matter device registered.", true);
      try {
        await this.#refresh();
        if (operation.isCurrent()) this.#select(deviceSources.matter.key(node.node_id));
      } catch {
        if (operation.isCurrent())
          $("notice").textContent = "Matter device registered. Refresh to check its connection.";
      }
    } catch (error) {
      if (!operation.isCurrent()) return;
      if (error.status === 401 || error.status === 403) return this.#denied();
      $("matter-pair-progress").textContent = "";
      $("matter-pair-error").textContent = error.message;
      await this.#refresh().catch(() => {});
    } finally {
      if (operation.isCurrent()) {
        this.#busy(false);
        $("matter-code").value = "";
      }
      operation.finish();
    }
  }
}
