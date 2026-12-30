import { accessDenied } from "./json-client.js";
import { active, reportRun, updateInventory } from "./ui/imaging/runs.js";
import {
  Panel,
  BootMode,
  canEdit,
  canFlash,
  flashOptions,
  imageSelection,
  wifiChoice,
} from "./ui/imaging/selection.js";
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

export class PicoController {
  #state = initialState();
  #io;
  #inventory;
  #inspection;
  #submission;
  #status;
  #cancelTimer;
  #latest;

  constructor(io) {
    this.#io = io;
    this.#inventory = io.requests.operation();
    this.#inspection = io.requests.operation();
    this.#submission = io.requests.operation();
    this.#status = io.requests.operation();
  }
  get state() {
    return this.#state;
  }
  #commit(change) {
    const previous = this.state;
    this.#state = { ...previous, ...change };
    if (previous.activeRunId !== this.state.activeRunId) {
      this.#cancelTimer?.();
      this.#cancelTimer = undefined;
      this.#status.cancel();
      this.#schedule();
    }
    this.#io.publish(this.state, previous);
  }
  #edit(fields) {
    this.#commit({ panel: { ...this.state.panel, ...fields } });
  }
  #onError(handle) {
    return (error) => (accessDenied(error) ? this.#io.denied() : handle(error));
  }
  session(signedIn) {
    if (this.state.signedIn === signedIn) return;
    if (signedIn) {
      this.#commit({ signedIn });
      void this.refresh();
    } else {
      this.#io.requests.reset();
      this.#latest = undefined;
      this.#commit(initialState());
    }
  }
  refresh() {
    if (!this.state.signedIn) return;
    const before = this.#latest;
    this.#commit({ loading: true, inventoryError: null });
    return this.#inventory.run(
      (signal) => this.#io.gateway.inventory(signal),
      (snapshot) => {
        const observed = this.#latest !== before ? this.#latest : undefined;
        this.#commit(updateInventory(this.state, snapshot, observed));
      },
      this.#onError(({ message }) => this.#commit({ loading: false, inventoryError: message })),
    );
  }
  close() {
    this.#inspection.cancel();
    this.#commit({ panel: null });
  }
  open(id) {
    const { signedIn, targets, panel } = this.state;
    const target = targets.find((board) => board.id === id) ?? (panel?.target.id === id && panel.target);
    if (!signedIn || !target) return;
    this.#commit({
      panel: {
        target,
        inspection: Symbol(),
        phase: Panel.loading,
        features: [],
        selected: new Set(),
        run: null,
        pollError: null,
        message: "",
        ssid: "",
        savedWifi: null,
        reuseWifi: false,
        transport: "",
      },
    });
    return this.#inspection.run(
      (signal) => this.#io.gateway.catalog(signal),
      (catalog, { signal }) => this.#inspect(catalog, signal),
      this.#onError(({ message }) => this.#edit({ phase: Panel.error, message })),
    );
  }
  async #inspect(catalog, signal) {
    const { gateway } = this.#io;
    const { target, run } = this.state.panel;
    this.#edit({ features: catalog.features, transport: catalog.defaultWifiTransport });
    const [latest] = target.history;
    if (latest && !run) {
      const detail = await gateway.run(latest.id, signal);
      if (signal.aborted) return;
      if (!this.state.panel.run) {
        if (active(detail) && this.state.activeRunId === null) this.#record(detail);
        else this.#edit({ run: detail });
      }
    }
    let installed = null;
    if (!active(this.state.panel.run)) {
      const board = this.state.targets.find((item) => item.id === target.id);
      if (!board?.available)
        return this.#edit({
          phase: Panel.unavailable,
          message:
            this.state.panel.target.unavailableReason ?? "This Pico is no longer connected. Use Refresh USB to check.",
        });
      if (board.mode === BootMode.runtime) installed = await gateway.inspect(target.id, signal);
      if (signal.aborted) return;
    }
    const current = this.state.panel.run;
    this.#edit(imageSelection(catalog, installed, active(current) ? current : null));
  }
  select(id, checked) {
    if (canEdit(this.state)) this.#edit({ selected: this.state.panel.selected.change(id, checked) });
  }
  setWifi(choice) {
    if (canEdit(this.state)) this.#edit(wifiChoice(this.state.panel, choice));
  }
  flash(password) {
    if (!canFlash(this.state)) return;
    const { panel } = this.state;
    const body = flashOptions(panel, password);
    this.#commit({ submitting: true, panel: { ...panel, message: "" } });
    return this.#submission.run(
      (signal) => this.#io.gateway.flash(panel.target.id, body, signal),
      (run) => {
        const { targets, activeRunId } = this.state;
        if (activeRunId !== null || this.#latest?.id === run.id) return;
        if (targets.some((board) => board.history.some((item) => item.id === run.id)))
          this.#commit({ activeRunId: run.id });
        else this.#record(run);
      },
      this.#onError(({ message }) => {
        if (this.state.panel?.inspection === panel.inspection) this.#edit({ message });
        void this.refresh();
      }),
      () => this.#commit({ submitting: false }),
    );
  }
  #record(run) {
    const change = reportRun(this.state, run);
    this.#latest = run;
    this.#commit(change);
  }
  #schedule() {
    const { activeRunId: id, pollMilliseconds } = this.state;
    if (id === null) return;
    const cancel = this.#io.schedule(() => {
      if (this.#cancelTimer !== cancel) return;
      this.#cancelTimer = undefined;
      void this.#status.run(
        (signal) => this.#io.gateway.run(id, signal),
        (run) => {
          this.#record(run);
          if (!active(run)) void this.refresh();
        },
        this.#onError((error) => this.#pollFailed(id, error)),
        () => this.#schedule(),
      );
    }, pollMilliseconds);
    this.#cancelTimer = cancel;
  }
  #pollFailed(id, { status, message }) {
    const { panel } = this.state;
    const visible = panel?.run?.id === id;
    if (status === 404) {
      this.#commit({ activeRunId: null, panel: visible ? { ...panel, run: null, pollError: null, message } : panel });
      void this.refresh();
    } else if (visible) this.#edit({ pollError: message });
  }
}
