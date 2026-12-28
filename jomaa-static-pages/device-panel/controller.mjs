export const Access = Object.freeze({
  signedIn: "signedIn",
  signedOut: "signedOut",
  checking: "checking",
  signingIn: "signingIn",
});
import {
  deviceIds,
  selectedDevices,
  summarize,
  refreshSelection,
} from "./selection.mjs";
import {
  planCommands,
  QueuedCommand,
  settling,
  completed,
} from "./commands.mjs";
import { describeError, isAuthError } from "./feedback.mjs";
export {
  selectedDevices,
  describeSelection,
  summarize,
  deviceStatus,
  roomTabs,
} from "./selection.mjs";
export { HUB_TIMEOUT, HUB_UNREACHABLE } from "./feedback.mjs";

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

/** Coordinates requests, confirmed observations, and optimistic device updates. */
export class LightsController {
  #gateway;
  #requests;
  #state = initialState(Access.checking, 0);
  #view = 0;
  #batch = null;
  #queue = new QueuedCommand();
  #observation;
  #signIn;
  #powerAfterRead = false;
  #listeners = new Set();

  /** @param {{gateway: LightsGateway, requests: object}} dependencies */
  constructor({ gateway, requests }) {
    this.#gateway = gateway;
    this.#requests = requests;
    this.#observation = requests.operation();
    this.#signIn = requests.operation();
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
    this.#queue.clear();
    this.#view++;
    this.#powerAfterRead = false;
    this.#update({
      ...initialState(authentication, this.#state.session + 1),
      loginMessage,
    });
  }

  #expire(error) {
    const wasSignedIn = this.#state.authentication === Access.signedIn;
    const refusal =
      error.status === 403 &&
      error.message &&
      error.message !== "Request failed"
        ? error.message
        : null;
    this.#startSession(Access.signedOut, {
      text:
        refusal ?? (wasSignedIn ? "Your session ended. Sign in again." : ""),
      error: refusal !== null,
    });
  }

  async signIn(credentials) {
    if (this.#state.authentication !== Access.signedOut) return false;
    this.#observation.cancel();
    const request = this.#signIn.begin();
    this.#update({
      authentication: Access.signingIn,
      loading: false,
      loginMessage: noMessage,
      reconnect: false,
    });
    try {
      await this.#gateway.signIn(credentials, { signal: request.signal });
      if (!request.isCurrent()) return false;
      request.finish();
      this.#startSession(Access.signedIn);
      await this.refresh();
      return this.#state.authentication === Access.signedIn;
    } catch (error) {
      if (request.isCurrent())
        this.#update({
          authentication: Access.signedOut,
          loginMessage: { text: describeError(error), error: true },
        });
      return false;
    } finally {
      request.finish();
    }
  }

  async refresh(background = false) {
    if (this.#state.authentication === Access.signingIn) return;
    if (background && (this.#state.loading || this.#batch)) return;
    const request = this.#observation.begin();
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
      const { inventory, selected } = refreshSelection(this.#state, targets);
      this.#update({
        authentication: Access.signedIn,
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
    if (this.#state.authentication !== Access.signedIn) return;
    const selected = [...new Set(ids)].filter((id) =>
      this.#state.targets.has(id),
    );
    const change = this.#changeSelection(selected);
    if (!change) return;
    const request = this.#observation.begin();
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
    this.#queue.clear();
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
    if (this.#state.authentication === Access.signedIn) {
      const failed = Object.fromEntries(
        selectedDevices(this.#state).map((id) => [id, reason]),
      );
      this.#update({ failed, stale: this.#state.confirmed !== null });
    } else {
      this.#update({
        authentication: Access.signedOut,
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
      this.#state.authentication !== Access.signedIn ||
      !this.#state.selected.length ||
      this.#state.loading
    )
      return;
    const intent = { changes, swatch, view: this.#view };
    if (this.#batch) return this.#queue.put(intent);
    this.#observation.cancel();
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
    this.#update(settling(this.#state, batch, id, reason, projected));
  }

  #finishCommand(batch) {
    if (this.#batch !== batch) return;
    this.#batch = null;
    const queued = this.#queue.take();
    this.#update(batch.view === this.#view ? completed(batch) : {});
    if (!queued) return;
    if (queued.intent.view === this.#view && !this.#batch) {
      this.#startCommand(queued.intent).then(queued.resolve, queued.reject);
    } else {
      queued.resolve();
    }
  }
}
