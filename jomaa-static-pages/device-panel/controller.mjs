const FEATURES = ["brightness", "colorTemperature", "color"];

const powerOnly = Object.freeze({
  brightness: false,
  colorTemperature: false,
  color: false,
});

const observationRequest = "observation";
const signInRequest = "sign-in";

const noMessage = Object.freeze({ text: "", error: false });

function initialState(authentication, session) {
  return {
    authentication,
    session,
    targets: new Map(),
    targetsLoaded: false,
    selected: [],
    confirmed: null,
    pending: new Map(),
    failed: {},
    stale: false,
    loading: false,
    color: null,
    swatch: null,
    loginMessage: noMessage,
    reconnect: false,
    announcement: "",
  };
}

const featuresOf = (targets, id) => targets.get(id)?.features ?? powerOnly;

function deviceIds(targets, id, seen = new Set()) {
  const target = targets.get(id);
  if (target?.kind !== "room") return [id];
  if (seen.has(id)) return [];
  seen.add(id);
  return target.members.flatMap((member) => deviceIds(targets, member, seen));
}

export function selectedDevices({ targets, selected }) {
  return [...new Set(selected.flatMap((id) => deviceIds(targets, id)))];
}

function deviceCommand(changes, features) {
  if (changes.on === false) return { on: false };
  if (
    (changes.color !== undefined && !features.color) ||
    (changes.colorTemperaturePct !== undefined && !features.colorTemperature) ||
    (changes.brightness !== undefined &&
      !features.brightness &&
      changes.brightness < 50)
  )
    return { on: false };
  if (changes.brightness !== undefined && !features.brightness) {
    const { brightness, ...rest } = changes;
    if (rest.color === undefined && rest.colorTemperaturePct === undefined)
      return null;
    return rest;
  }
  return changes;
}

export function describeSelection(state) {
  const chosen = state.selected.flatMap((id) => state.targets.get(id) ?? []);
  if (!chosen.length) return null;
  return {
    name: chosen.map((target) => target.name).join(" + "),
    deviceCount: selectedDevices(state).length,
    features: Object.fromEntries(
      FEATURES.map((feature) => [
        feature,
        chosen.some((target) => target.features[feature]),
      ]),
    ),
  };
}

export function summarize({ devices, targets, failed }) {
  const entries = Object.entries(devices ?? {})
    .filter(([id]) => !Object.hasOwn(failed, id))
    .map(([id, state]) => ({
      state,
      features: featuresOf(targets, id),
    }));
  const pick = (feature, field) => {
    const capable = entries.filter((device) => device.features[feature]);
    const lit = capable.filter((device) => device.state.on);
    const values = [
      ...new Set((lit.length ? lit : capable).map(({ state }) => state[field])),
    ];
    return { value: values[0] ?? null, mixed: values.length > 1 };
  };
  return {
    total: entries.length,
    on: entries.filter(({ state }) => state.on).length,
    brightness: pick("brightness", "brightness"),
    temperature: pick("colorTemperature", "colorTemperaturePct"),
  };
}

function applyChanges(state, changes, features) {
  if (!state) return undefined;
  return {
    on: changes.on ?? state.on,
    brightness:
      features.brightness && changes.brightness !== undefined
        ? changes.brightness
        : state.brightness,
    colorTemperaturePct:
      features.colorTemperature && changes.colorTemperaturePct !== undefined
        ? changes.colorTemperaturePct
        : state.colorTemperaturePct,
  };
}

export function deviceStatus({ pending, failed, devices }, id) {
  if (pending.has(id)) return "pending";
  if (Object.hasOwn(failed, id)) return "offline";
  if (!devices || !Object.hasOwn(devices, id)) return "unknown";
  return devices[id].on ? "on" : "off";
}

function planCommands(state, changes) {
  return selectedDevices(state).flatMap((id) => {
    const features = featuresOf(state.targets, id);
    const current = state.confirmed?.[id];
    if (
      changes.brightness !== undefined &&
      changes.color === undefined &&
      changes.colorTemperaturePct === undefined &&
      changes.on !== false &&
      features.brightness &&
      !features.color &&
      current?.on !== true
    )
      return [];
    const command = deviceCommand(changes, features);
    return command
      ? [{ id, command, projected: applyChanges(current, command, features) }]
      : [];
  });
}

function mergeIntents(queued, current) {
  if (current.changes.on === false) return current;
  const changes = { ...queued.changes, ...current.changes };
  if (current.changes.color !== undefined) delete changes.colorTemperaturePct;
  if (current.changes.colorTemperaturePct !== undefined) delete changes.color;
  return {
    ...current,
    changes,
    swatch:
      current.changes.color !== undefined ? current.swatch : queued.swatch,
  };
}

export const HUB_TIMEOUT = "The hub took too long to respond.";
export const HUB_UNREACHABLE = "Can't reach the hub. Check your connection.";
const BAD_RESPONSE = "The hub sent an unexpected response.";

function describeError(error) {
  if (error?.name === "TimeoutError") return HUB_TIMEOUT;
  if (error instanceof TypeError) return HUB_UNREACHABLE;
  if (error?.name === "BadResponse" || error instanceof SyntaxError)
    return BAD_RESPONSE;
  if (typeof error?.status === "number") {
    const text = error.message;
    if (!text || text === "Request failed")
      return `The hub answered with HTTP ${error.status}.`;
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
  }
  return "Something went wrong.";
}

const isAuthError = (error) => error?.status === 401 || error?.status === 403;

/**
 * @typedef {object} LightsGateway
 * @property {(options: {signal: AbortSignal}) => Promise<void>} prepare
 * @property {(credentials: object, options: {signal: AbortSignal}) => Promise<void>} signIn
 * @property {(options: {signal: AbortSignal}) => Promise<object[]>} targets
 * @property {(id: string, options: {signal: AbortSignal}) => Promise<{devices: object, failed: Record<string, string>}>} state
 * @property {(id: string, changes: object) => Promise<Record<string, string>>} command
 */

/** Coordinates requests, confirmed observations, and optimistic device updates. */
export class LightsController {
  #gateway;
  #requests;
  #state = initialState("checking", 0);
  #view = 0;
  #batch = null;
  #queued = null;
  #powerAfterRead = false;
  #listeners = new Set();

  /** @param {{gateway: LightsGateway, requests: object}} dependencies */
  constructor({ gateway, requests }) {
    this.#gateway = gateway;
    this.#requests = requests;
  }

  get state() {
    const { confirmed, pending, ...state } = this.#state;
    const devices =
      confirmed === null
        ? null
        : {
            ...confirmed,
            ...Object.fromEntries([...pending].filter(([, value]) => value)),
          };
    return {
      ...state,
      devices,
      pending: new Set(pending.keys()),
      busy: this.#batch !== null,
    };
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #update(change) {
    this.#state = { ...this.#state, ...change };
    const snapshot = this.state;
    for (const listener of this.#listeners) listener(snapshot);
  }

  #startSession(authentication, loginMessage = noMessage) {
    this.#requests.reset();
    this.#batch = null;
    this.#takeQueue()?.resolve();
    this.#view++;
    this.#powerAfterRead = false;
    this.#update({
      ...initialState(authentication, this.#state.session + 1),
      loginMessage,
    });
  }

  #expire(error) {
    const wasSignedIn = this.#state.authentication === "signedIn";
    const refusal =
      error.status === 403 &&
      error.message &&
      error.message !== "Request failed"
        ? error.message
        : null;
    this.#startSession("signedOut", {
      text:
        refusal ?? (wasSignedIn ? "Your session ended. Sign in again." : ""),
      error: refusal !== null,
    });
  }

  async signIn(credentials) {
    if (this.#state.authentication !== "signedOut") return false;
    this.#requests.cancel(observationRequest);
    const request = this.#requests.begin(signInRequest);
    this.#update({
      authentication: "signingIn",
      loading: false,
      loginMessage: noMessage,
      reconnect: false,
    });
    try {
      await this.#gateway.signIn(credentials, { signal: request.signal });
      if (!request.isCurrent()) return false;
      request.finish();
      this.#startSession("signedIn");
      await this.refresh();
      return this.#state.authentication === "signedIn";
    } catch (error) {
      if (request.isCurrent())
        this.#update({
          authentication: "signedOut",
          loginMessage: { text: describeError(error), error: true },
        });
      return false;
    } finally {
      request.finish();
    }
  }

  async refresh(background = false) {
    if (this.#state.authentication === "signingIn") return;
    if (background && (this.#state.loading || this.#batch)) return;
    const request = this.#requests.begin(observationRequest);
    const options = { signal: request.signal };
    this.#update({ loading: !background, reconnect: false });
    try {
      if (!background) {
        await this.#waitForCommands(request);
        if (!request.isCurrent()) return;
        await this.#gateway.prepare(options);
      }
      if (!request.isCurrent()) return;
      const targets = await this.#gateway.targets(options);
      if (!request.isCurrent()) return;
      const inventory = new Map(targets.map((target) => [target.id, target]));
      const initial =
        targets.find((target) => target.kind === "room") ?? targets[0];
      const selected = this.#state.targetsLoaded
        ? this.#state.selected.filter((id) => inventory.has(id))
        : initial
          ? [initial.id]
          : [];
      this.#update({
        authentication: "signedIn",
        targets: inventory,
        targetsLoaded: true,
        ...this.#changeSelection(selected),
      });
      await this.#readSelection(request);
    } catch (error) {
      if (request.isCurrent()) this.#readFailed(error);
    } finally {
      this.#finishRead(request);
    }
  }

  async select(ids) {
    if (this.#state.authentication !== "signedIn") return;
    const selected = [...new Set(ids)].filter((id) =>
      this.#state.targets.has(id),
    );
    const change = this.#changeSelection(selected);
    if (!change) return;
    const request = this.#requests.begin(observationRequest);
    this.#update({ ...change, loading: selected.length > 0 });
    try {
      await this.#readSelection(request);
    } catch (error) {
      if (request.isCurrent()) this.#readFailed(error);
    } finally {
      this.#finishRead(request);
    }
  }

  #changeSelection(selected) {
    if (
      this.#state.selected.length === selected.length &&
      this.#state.selected.every((id) => selected.includes(id))
    )
      return null;
    this.#view++;
    this.#powerAfterRead = false;
    this.#takeQueue()?.resolve();
    return {
      selected,
      confirmed: null,
      pending: new Map(),
      failed: {},
      stale: false,
      color: null,
      swatch: null,
      announcement: "",
    };
  }

  async #waitForCommands(request) {
    // Observations and home picker updates wait for commands sent to the hub.
    if (!request.isCurrent() || !this.#batch) return;
    const canceled = Promise.withResolvers();
    request.signal.addEventListener("abort", canceled.resolve, { once: true });
    try {
      while (request.isCurrent() && this.#batch) {
        await Promise.race([this.#batch.done, canceled.promise]);
      }
    } finally {
      request.signal.removeEventListener("abort", canceled.resolve);
    }
  }

  async #readSelection(request) {
    const { selected, targets } = this.#state;
    if (!selected.length) return;
    await this.#waitForCommands(request);
    if (!request.isCurrent()) return;
    const results = await Promise.allSettled(
      selected.map(async (id) => {
        try {
          return await this.#gateway.state(id, { signal: request.signal });
        } catch (error) {
          if (request.isCurrent() && isAuthError(error)) this.#expire(error);
          throw error;
        }
      }),
    );
    if (!request.isCurrent()) return;
    if (results.every((result) => result.status === "rejected"))
      throw results[0].reason;
    const devices = [];
    const failed = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        devices.push(...Object.entries(result.value.devices));
        failed.push(...Object.entries(result.value.failed));
      } else {
        for (const id of deviceIds(targets, selected[index])) {
          failed.push([id, describeError(result.reason)]);
        }
      }
    });
    this.#update({
      confirmed: Object.fromEntries(devices),
      failed: Object.fromEntries(failed),
      stale: false,
    });
  }

  #readFailed(error) {
    if (isAuthError(error)) {
      this.#expire(error);
      return;
    }
    const reason = describeError(error);
    if (this.#state.authentication === "signedIn") {
      const failed = Object.fromEntries(
        selectedDevices(this.#state).map((id) => [id, reason]),
      );
      this.#update({ failed, stale: this.#state.confirmed !== null });
    } else {
      this.#update({
        authentication: "signedOut",
        loginMessage: { text: reason, error: true },
        reconnect: true,
      });
    }
  }

  #finishRead(request) {
    if (!request.isCurrent()) return;
    request.finish();
    const toggle = this.#powerAfterRead;
    this.#powerAfterRead = false;
    this.#update({ loading: false });
    if (toggle && summarize(this.state).total) this.togglePower();
  }

  /** Repeated taps during a room read request one toggle of the observed state. */
  togglePower() {
    if (!this.#state.selected.length) return;
    if (this.#state.loading) {
      this.#powerAfterRead = true;
      return;
    }
    return this.command({ on: summarize(this.state).on === 0 });
  }

  /** Returns the active batch promise or the promise of the coalesced queued command. */
  command(changes, { swatch = null } = {}) {
    if (
      this.#state.authentication !== "signedIn" ||
      !this.#state.selected.length ||
      this.#state.loading
    )
      return;
    const intent = { changes, swatch, view: this.#view };
    if (this.#batch) {
      if (this.#queued) {
        this.#queued.intent = mergeIntents(this.#queued.intent, intent);
      } else {
        this.#queued = { intent, ...Promise.withResolvers() };
      }
      return this.#queued.promise;
    }
    this.#requests.cancel(observationRequest);
    return this.#startCommand(intent);
  }

  #startCommand(intent) {
    const commands = planCommands(this.#state, intent.changes);
    const batch = { ...intent, failures: 0 };
    this.#batch = batch;
    batch.done = Promise.resolve().then(async () => {
      try {
        await Promise.all(
          commands.map((command) => this.#settle(batch, command)),
        );
      } finally {
        this.#finishCommand(batch);
      }
    });
    const pending = new Map(
      commands.map(({ id, projected }) => [id, projected]),
    );
    const failed = Object.fromEntries(
      Object.entries(this.#state.failed).filter(([id]) => !pending.has(id)),
    );
    this.#update({ pending, failed, announcement: "Applying…" });
    return batch.done;
  }

  async #settle(batch, { id, command, projected }) {
    if (this.#batch !== batch) return;
    let reason = null;
    try {
      const failed = await this.#gateway.command(id, command);
      reason = Object.hasOwn(failed, id)
        ? failed[id]
        : (Object.values(failed)[0] ?? null);
    } catch (error) {
      if (this.#batch !== batch) return;
      if (isAuthError(error)) {
        this.#expire(error);
        return;
      }
      reason = describeError(error);
    }
    if (this.#batch !== batch || batch.view !== this.#view) return;
    const pending = new Map(this.#state.pending);
    pending.delete(id);
    const change = { pending };
    if (reason !== null) {
      batch.failures++;
      change.failed = { ...this.#state.failed, [id]: reason };
    } else if (projected) {
      change.confirmed = { ...this.#state.confirmed, [id]: projected };
    }
    this.#update(change);
  }

  #takeQueue() {
    const queued = this.#queued;
    this.#queued = null;
    return queued;
  }

  #finishCommand(batch) {
    if (this.#batch !== batch) return;
    this.#batch = null;
    const queued = this.#takeQueue();
    if (batch.view === this.#view) {
      const { color, colorTemperaturePct } = batch.changes;
      const change = {
        announcement: batch.failures
          ? `Done. ${batch.failures} not answering.`
          : "Done.",
      };
      if (!batch.failures && color !== undefined) {
        change.color = color;
        change.swatch = batch.swatch;
      }
      if (!batch.failures && colorTemperaturePct !== undefined) {
        change.color = null;
        change.swatch = null;
      }
      this.#update(change);
    } else {
      this.#update({});
    }
    if (!queued) return;
    if (queued.intent.view === this.#view && !this.#batch) {
      this.#startCommand(queued.intent).then(queued.resolve, queued.reject);
    } else {
      queued.resolve();
    }
  }
}
