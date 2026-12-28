const initialState = () => ({
  signedIn: false,
  targets: [],
  loading: false,
  inventoryError: null,
  pollMilliseconds: null,
  activeRunId: null,
  submitting: false,
  panel: null,
});

function active(run) {
  return run?.status === "queued" || run?.status === "running";
}

function belongsTo(run, target) {
  return run.targetId === target.id || run.runtimeTargetId === target.id;
}

function withRun(target, run) {
  if (!belongsTo(run, target)) return target;
  const { id, createdAt, status, features } = run;
  const entry = { id, createdAt, status, features };
  const history = target.history.some((previous) => previous.id === id)
    ? target.history.map((previous) => (previous.id === id ? entry : previous))
    : [entry, ...target.history];
  return { ...target, history };
}

function choose(features, selected, id, checked) {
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

function canEdit({ panel, submitting, activeRunId }) {
  return panel?.phase === "ready" && !submitting && activeRunId === null;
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

/** Tracks USB inventory, selected-board settings, and the host run for one browser session. */
export class PicoController {
  #state = initialState();
  #watchedRun = null;
  #lastObservedRun = null;
  #cancelTimer = null;
  #gateway;
  #requests;
  #schedule;
  #publish;
  #denied;

  constructor({ gateway, requests, schedule, publish, denied }) {
    this.#gateway = gateway;
    this.#requests = requests;
    this.#schedule = schedule;
    this.#publish = publish;
    this.#denied = denied;
  }

  get state() {
    return this.#state;
  }

  #update(patch) {
    const previous = this.#state;
    this.#state = { ...previous, ...patch };
    this.#publish(this.#state, previous);
  }

  #panel(patch) {
    this.#update({ panel: { ...this.#state.panel, ...patch } });
  }

  #handleDenial(error) {
    if (error.status !== 401 && error.status !== 403) return false;
    this.#denied();
    return true;
  }

  session(signedIn) {
    if (signedIn === this.#state.signedIn) return;
    if (signedIn) {
      this.#update({ signedIn: true });
      void this.refresh();
      return;
    }
    this.#watch(null);
    this.#lastObservedRun = null;
    this.#requests.reset();
    this.#update(initialState());
  }

  async refresh() {
    if (!this.#state.signedIn) return;
    const read = this.#requests.begin("inventory");
    const lastObserved = this.#lastObservedRun;
    this.#update({ loading: true, inventoryError: null });
    try {
      const result = await this.#gateway.inventory(read.signal);
      if (!read.isCurrent()) return;
      const recent = lastObserved !== this.#lastObservedRun ? this.#lastObservedRun : null;
      const targets = recent ? result.targets.map((target) => withRun(target, recent)) : result.targets;
      const listedRunId = result.activeRunId === recent?.id ? null : result.activeRunId;
      const activeRunId = this.#state.activeRunId ?? listedRunId;
      const currentPanel = this.#state.panel;
      const target = targets.find((item) => item.id === currentPanel?.target.id);
      this.#update({
        targets,
        activeRunId,
        pollMilliseconds: result.pollMilliseconds,
        loading: false,
        panel: target ? { ...currentPanel, target } : currentPanel,
      });
      this.#watch(activeRunId);
    } catch (error) {
      if (read.isCurrent() && !this.#handleDenial(error))
        this.#update({ loading: false, inventoryError: error.message });
    } finally {
      read.finish();
    }
  }

  close() {
    this.#requests.cancel("inspection");
    this.#update({ panel: null });
  }

  async open(targetId) {
    const target =
      this.#state.targets.find((item) => item.id === targetId) ??
      (this.#state.panel?.target.id === targetId ? this.#state.panel.target : null);
    if (!this.#state.signedIn || !target) return;
    const read = this.#requests.begin("inspection");
    this.#update({
      panel: {
        target,
        phase: "loading",
        message: "",
        features: [],
        selected: new Set(),
        savedWifi: null,
        reuseWifi: false,
        ssid: "",
        transport: "",
        run: null,
        pollError: null,
      },
    });
    try {
      const catalog = await this.#gateway.catalog(read.signal);
      if (!read.isCurrent()) return;
      this.#panel({ features: catalog.features, transport: catalog.defaultWifiTransport });
      const latest = this.#state.panel.target.history[0];
      if (latest && !this.#state.panel.run) {
        const run = await this.#gateway.run(latest.id, read.signal);
        if (!read.isCurrent()) return;
        if (!this.#state.panel.run) {
          if (active(run) && this.#state.activeRunId === null) this.#observe(run);
          else this.#panel({ run });
        }
      }
      const current = this.#state.panel;
      if (active(current.run)) {
        this.#panel({
          phase: "ready",
          selected: new Set(current.run.features),
          transport: current.run.wifiTransport ?? catalog.defaultWifiTransport,
        });
        return;
      }

      if (!this.#state.targets.some((item) => item.id === targetId && item.available)) {
        this.#panel({
          phase: "unavailable",
          message: current.target.unavailableReason ?? "This Pico is no longer connected. Use Refresh USB to check.",
        });
        return;
      }
      const installed = current.target.mode === "runtime" ? await this.#gateway.inspect(targetId, read.signal) : null;
      if (!read.isCurrent()) return;
      const run = this.#state.panel.run;
      const enabled = (feature) =>
        active(run)
          ? run.features.includes(feature.id)
          : installed
            ? installed.features.includes(feature.id)
            : feature.default;
      const features = catalog.features;
      const selected = features.reduce(
        (previous, feature) => (enabled(feature) ? choose(features, previous, feature.id, true) : previous),
        new Set(),
      );
      this.#panel({
        phase: "ready",
        selected,
        savedWifi: installed?.wifi ?? null,
        reuseWifi: Boolean(installed?.wifi),
        ssid: installed?.wifi?.ssid ?? "",
        transport: (active(run) ? run.wifiTransport : installed?.wifi?.transport) ?? catalog.defaultWifiTransport,
      });
    } catch (error) {
      if (read.isCurrent() && !this.#handleDenial(error)) this.#panel({ phase: "error", message: error.message });
    } finally {
      read.finish();
    }
  }

  select(id, checked) {
    const panel = this.#state.panel;
    if (canEdit(this.#state)) this.#panel({ selected: choose(panel.features, panel.selected, id, checked) });
  }

  setWifi({ reuseWifi, ssid, transport }) {
    if (canEdit(this.#state)) this.#panel({ reuseWifi, ssid, transport });
  }

  async flash(password) {
    if (!canFlash(this.#state)) return;
    const panel = this.#state.panel;
    const targetId = panel.target.id;
    const request = this.#requests.begin("flash");
    let wifi = null;
    if (panel.selected.has("wifi")) {
      wifi =
        panel.reuseWifi && panel.savedWifi
          ? { ...panel.savedWifi, password: null }
          : { ssid: panel.ssid, password, transport: panel.transport };
    }
    this.#update({ submitting: true, panel: { ...panel, message: "" } });
    try {
      const run = await this.#gateway.flash(
        targetId,
        { features: selectedFeatures(panel).map((item) => item.id), wifi },
        request.signal,
      );
      if (!request.isCurrent()) return;
      this.#acknowledgeFlash(run);
    } catch (error) {
      if (!request.isCurrent() || this.#handleDenial(error)) return;
      if (this.#state.panel?.target.id === targetId) this.#panel({ message: error.message });
      void this.refresh();
    } finally {
      if (request.isCurrent()) this.#update({ submitting: false });
      request.finish();
    }
  }

  #acknowledgeFlash(run) {
    if (this.#lastObservedRun?.id === run.id || this.#state.activeRunId !== null) return;
    const alreadyListed = this.#state.targets.some((target) => target.history.some((entry) => entry.id === run.id));
    if (alreadyListed) {
      this.#update({ activeRunId: run.id });
      this.#watch(run.id);
    } else {
      this.#observe(run);
    }
  }

  #observe(run) {
    this.#lastObservedRun = run;
    const targets = this.#state.targets.map((target) => withRun(target, run));
    const panel = this.#state.panel;
    const match = panel && belongsTo(run, panel.target);
    const activeRunId = active(run) ? run.id : null;
    this.#update({
      targets,
      activeRunId,
      panel: match
        ? {
            ...panel,
            target: withRun(panel.target, run),
            run,
            selected: active(run) ? new Set(run.features) : panel.selected,
            transport: active(run) ? (run.wifiTransport ?? panel.transport) : panel.transport,
            pollError: null,
          }
        : panel,
    });
    this.#watch(activeRunId);
  }

  #watch(id) {
    if (this.#watchedRun === id) return;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    this.#requests.cancel("poll");
    this.#watchedRun = id;
    if (id !== null) this.#schedulePoll(id);
  }

  #schedulePoll(id) {
    this.#cancelTimer = this.#schedule(() => {
      this.#cancelTimer = null;
      void this.#poll(id);
    }, this.#state.pollMilliseconds);
  }

  async #poll(id) {
    const request = this.#requests.begin("poll");
    try {
      const run = await this.#gateway.run(id, request.signal);
      if (!request.isCurrent()) return;
      this.#observe(run);
      if (active(run)) this.#schedulePoll(id);
      else void this.refresh();
    } catch (error) {
      if (!request.isCurrent() || this.#handleDenial(error)) return;
      if (error.status === 404) {
        this.#watch(null);
        const panel = this.#state.panel;
        this.#update({
          activeRunId: null,
          panel: panel?.run?.id === id ? { ...panel, run: null, pollError: null, message: error.message } : panel,
        });
        void this.refresh();
      } else {
        if (this.#state.panel?.run?.id === id) this.#panel({ pollError: error.message });
        this.#schedulePoll(id);
      }
    } finally {
      request.finish();
    }
  }
}
