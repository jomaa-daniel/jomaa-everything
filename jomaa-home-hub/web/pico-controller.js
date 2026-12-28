import { RunMonitor, active, reportRun, updateInventory } from "./ui/imaging/runs.js";
import { Panel, BootMode, canEdit, canFlash, choose, flashOptions, imageSelection } from "./ui/imaging/selection.js";
export { Panel, BootMode, usesWifi, canFlash, selectedFeatures, missingFeatureChoice } from "./ui/imaging/selection.js";

function initialState() {
  return {
    signedIn: false,
    targets: [],
    activeRunId: null,
    pollMilliseconds: null,
    submitting: false,
    loading: false,
    inventoryError: null,
    panel: null,
  };
}

function beginInspection(target) {
  return {
    target,
    features: [],
    selected: new Set(),
    phase: Panel.loading,
    message: "",
    run: null,
    pollError: null,
    savedWifi: null,
    reuseWifi: false,
    transport: "",
    ssid: "",
  };
}

/** Selection and inspection are independent of host-wide writes. */
export class PicoController {
  #state = initialState();
  #gateway;
  #scope;
  #monitor;
  #inventory;
  #inspection;
  #submission;
  #publish;
  #denied;
  #latest;
  constructor({ gateway, requests, schedule, publish, denied }) {
    this.#scope = requests;
    this.#publish = publish;
    this.#denied = denied;
    this.#gateway = gateway;
    this.#inventory = requests.operation();
    this.#submission = requests.operation();
    this.#inspection = requests.operation();
    this.#monitor = new RunMonitor({
      requests,
      schedule,
      delay: () => this.state.pollMilliseconds,
      read: gateway.run.bind(gateway),
      receive: (run) => {
        this.#record(run);
        if (!active(run)) void this.refresh();
      },
      fail: (id, error) => this.#pollFailed(id, error),
    });
  }
  get state() {
    return this.#state;
  }
  #update(change) {
    const previous = this.state;
    const next = { ...previous, ...change };
    this.#state = next;
    this.#publish(next, previous);
  }
  #patchPanel(change) {
    const { panel } = this.state;
    if (panel) this.#update({ panel: { ...panel, ...change } });
  }
  #applyHost(change) {
    this.#update(change);
    this.#monitor.watch(this.state.activeRunId);
  }
  #record(run) {
    this.#latest = run;
    this.#applyHost(reportRun(this.state, run));
  }
  #restricted(error) {
    const denied = [401, 403].includes(error.status);
    if (denied) this.#denied();
    return denied;
  }
  session(signedIn) {
    if (this.state.signedIn === signedIn) return;
    if (!signedIn) {
      this.#scope.reset();
      this.#monitor.watch(null);
      this.#latest = undefined;
      this.#update(initialState());
      return;
    }
    this.#update({ signedIn });
    void this.refresh();
  }
  async refresh() {
    if (!this.state.signedIn) return;
    const prior = this.#latest;
    const read = this.#inventory.begin();
    this.#update({ inventoryError: null, loading: true });
    try {
      const snapshot = await this.#gateway.inventory(read.signal);
      if (read.isCurrent()) {
        const newer = this.#latest === prior ? undefined : this.#latest;
        this.#applyHost(updateInventory(this.state, snapshot, newer));
      }
    } catch (error) {
      if (read.isCurrent() && !this.#restricted(error)) this.#update({ inventoryError: error.message, loading: false });
    } finally {
      read.finish();
    }
  }
  close() {
    this.#inspection.cancel();
    this.#update({ panel: null });
  }
  async open(id) {
    const { signedIn, targets, panel } = this.state;
    const target = targets.find((device) => device.id === id) ?? (panel?.target.id === id ? panel.target : null);
    if (!signedIn || !target) return;
    const request = this.#inspection.begin();
    this.#update({ panel: beginInspection(target) });
    try {
      const catalog = await this.#gateway.catalog(request.signal);
      if (!request.isCurrent()) return;
      this.#patchPanel({ features: catalog.features, transport: catalog.defaultWifiTransport });
      const { history } = this.state.panel.target;
      if (history.length && !this.state.panel.run) {
        const run = await this.#gateway.run(history[0].id, request.signal);
        if (!request.isCurrent()) return;
        if (!this.state.panel.run) this.#resume(run);
      }
      const current = this.state.panel;
      if (active(current.run)) {
        this.#patchPanel({
          phase: Panel.ready,
          selected: new Set(current.run.features),
          transport: current.run.wifiTransport ?? catalog.defaultWifiTransport,
        });
        return;
      }
      const connected = this.state.targets.find((device) => device.id === id);
      if (!connected?.available) {
        this.#patchPanel({
          message: current.target.unavailableReason ?? "This Pico is no longer connected. Use Refresh USB to check.",
          phase: Panel.unavailable,
        });
        return;
      }
      let installed = null;
      if (connected.mode === BootMode.runtime) installed = await this.#gateway.inspect(id, request.signal);
      if (request.isCurrent()) {
        const { run } = this.state.panel;
        this.#patchPanel(imageSelection(catalog, installed, active(run) ? run : null));
      }
    } catch (error) {
      if (request.isCurrent() && !this.#restricted(error))
        this.#patchPanel({ message: error.message, phase: Panel.error });
    } finally {
      request.finish();
    }
  }
  #resume(run) {
    if (active(run) && this.state.activeRunId === null) this.#record(run);
    else this.#patchPanel({ run });
  }
  select(id, checked) {
    if (!canEdit(this.state)) return;
    const { features, selected } = this.state.panel;
    this.#patchPanel({ selected: choose(features, selected, id, checked) });
  }
  setWifi({ ssid, transport, reuseWifi }) {
    if (canEdit(this.state)) this.#patchPanel({ ssid, transport, reuseWifi });
  }
  async flash(password) {
    if (!canFlash(this.state)) return;
    const { panel } = this.state;
    const { id } = panel.target;
    const request = this.#submission.begin();
    const body = flashOptions(panel, password);
    this.#update({ panel: { ...panel, message: "" }, submitting: true });
    try {
      const result = await this.#gateway.flash(id, body, request.signal);
      if (request.isCurrent()) this.#submitted(result);
    } catch (error) {
      if (!request.isCurrent() || this.#restricted(error)) return;
      if (this.state.panel?.target.id === id) this.#patchPanel({ message: error.message });
      void this.refresh();
    } finally {
      if (request.isCurrent()) this.#update({ submitting: false });
      request.finish();
    }
  }
  #submitted(run) {
    if (this.state.activeRunId !== null || run.id === this.#latest?.id) return;
    for (const board of this.state.targets) {
      if (board.history.some((item) => item.id === run.id)) {
        this.#applyHost({ activeRunId: run.id });
        return;
      }
    }
    this.#record(run);
  }
  #pollFailed(id, error) {
    if (this.#restricted(error)) return;
    const match = this.state.panel?.run?.id === id;
    if (error.status !== 404) {
      if (match) this.#patchPanel({ pollError: error.message });
      return;
    }
    const { panel } = this.state;
    const cleared = match ? { ...panel, run: null, pollError: null, message: error.message } : panel;
    this.#applyHost({ activeRunId: null, panel: cleared });
    void this.refresh();
  }
}
