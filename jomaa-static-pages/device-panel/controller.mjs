import {
  deviceIds,
  selectedDevices,
  summarize,
  refreshSelection,
} from "./selection.mjs";
import { CommandBatch, QueuedCommand } from "./commands.mjs";
import { describeError, isAuthError } from "./feedback.mjs";
export {
  selectedDevices,
  describeSelection,
  summarize,
  deviceStatus,
  roomTabs,
  Status,
} from "./selection.mjs";
export { HUB_TIMEOUT, HUB_UNREACHABLE } from "./feedback.mjs";

export const Access = Object.freeze({
  signedIn: "signedIn",
  signedOut: "signedOut",
  checking: "checking",
  signingIn: "signingIn",
});
const clearMessage = Object.freeze({ text: "", error: false });

function clearView(selected = []) {
  return {
    selected,
    confirmed: null,
    failed: {},
    pending: new Map(),
    stale: false,
    color: null,
    swatch: null,
    announcement: "",
  };
}
function emptySession(authentication, session, loginMessage = clearMessage) {
  return {
    ...clearView(),
    authentication,
    session,
    loginMessage,
    targets: new Map(),
    targetsLoaded: false,
    loading: false,
    reconnect: false,
  };
}
function viewState(state, busy) {
  const { confirmed, pending, ...page } = state;
  const devices = confirmed === null ? null : { ...confirmed };
  if (devices) for (const [id, next] of pending) if (next) devices[id] = next;
  return { ...page, busy, pending: new Set(pending.keys()), devices };
}

function observations(state, answers) {
  const confirmed = new Map(),
    failures = new Map();
  let observed = false;
  for (const [i, answer] of answers.entries()) {
    if (answer.status === "fulfilled") {
      observed = true;
      for (const [id, value] of Object.entries(answer.value.devices))
        confirmed.set(id, value);
      for (const [id, reason] of Object.entries(answer.value.failed))
        failures.set(id, reason);
    } else {
      const reason = describeError(answer.reason);
      for (const id of deviceIds(state.targets, state.selected[i]))
        failures.set(id, reason);
    }
  }
  if (!observed) throw answers[0].reason;
  return {
    confirmed: Object.fromEntries(confirmed),
    failed: Object.fromEntries(failures),
    stale: false,
  };
}

export class LightsController {
  #state = emptySession(Access.checking, 0);
  #requests;
  #gateway;
  #read;
  #login;
  #active;
  #queue = new QueuedCommand();
  #powerRequested = false;
  #listeners = new Set();

  constructor({ gateway, requests }) {
    this.#requests = requests;
    this.#gateway = gateway;
    this.#read = requests.operation();
    this.#login = requests.operation();
  }
  get state() {
    return viewState(this.#state, !!this.#active);
  }
  subscribe(listener) {
    listener(this.state);
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #publish(patch) {
    this.#state = { ...this.#state, ...patch };
    const next = this.state;
    this.#listeners.forEach((fn) => fn(next));
  }
  #replaceSession(access, message) {
    this.#active = undefined;
    this.#queue.clear();
    this.#powerRequested = false;
    this.#requests.reset();
    this.#publish(emptySession(access, this.#state.session + 1, message));
  }
  #deny(error) {
    const refused =
      error.status === 403 &&
      error.message &&
      error.message !== "Request failed";
    const expired = this.#state.authentication === Access.signedIn;
    this.#replaceSession(Access.signedOut, {
      text: refused
        ? error.message
        : expired
          ? "Your session ended. Sign in again."
          : "",
      error: !!refused,
    });
  }
  async signIn(credentials) {
    if (this.#state.authentication !== Access.signedOut) return false;
    this.#read.cancel();
    const attempt = this.#login.begin();
    this.#publish({
      loginMessage: clearMessage,
      authentication: Access.signingIn,
      reconnect: false,
      loading: false,
    });
    try {
      await this.#gateway.signIn(credentials, { signal: attempt.signal });
    } catch (error) {
      if (attempt.isCurrent())
        this.#publish({
          loginMessage: { error: true, text: describeError(error) },
          authentication: Access.signedOut,
        });
      attempt.finish();
      return false;
    }
    if (!attempt.isCurrent()) return false;
    attempt.finish();
    this.#replaceSession(Access.signedIn);
    await this.refresh();
    return this.#state.authentication === Access.signedIn;
  }
  async refresh(background = false) {
    if (this.#state.authentication === Access.signingIn) return;
    if (background && (this.#active || this.#state.loading)) return;
    await this.#observe(
      { loading: !background, reconnect: false },
      async (request) => {
        const options = { signal: request.signal };
        if (!background) {
          await this.#afterWrites(request);
          if (!request.isCurrent()) return;
          await this.#gateway.prepare(options);
        }
        if (!request.isCurrent()) return;
        const list = await this.#gateway.targets(options);
        if (!request.isCurrent()) return;
        const { inventory, selected } = refreshSelection(this.#state, list);
        this.#publish({
          ...this.#selection(selected),
          targets: inventory,
          targetsLoaded: true,
          authentication: Access.signedIn,
        });
      },
    );
  }
  async select(ids) {
    if (this.#state.authentication !== Access.signedIn) return;
    const next = Array.from(new Set(ids)).filter((id) =>
      this.#state.targets.has(id),
    );
    const patch = this.#selection(next);
    if (patch) await this.#observe({ ...patch, loading: !!next.length });
  }
  #selection(next) {
    const { selected } = this.#state;
    if (
      next.length === selected.length &&
      next.every((id) => selected.includes(id))
    )
      return;
    this.#powerRequested = false;
    this.#queue.clear();
    return clearView(next);
  }
  async #afterWrites(request) {
    if (!this.#active) return;
    const { promise, resolve } = Promise.withResolvers();
    const { signal } = request;
    signal.addEventListener("abort", resolve, { once: true });
    try {
      while (!signal.aborted && this.#active)
        await Promise.race([promise, this.#active.done]);
    } finally {
      signal.removeEventListener("abort", resolve);
    }
  }
  async #observe(patch, prepare) {
    const request = this.#read.begin();
    this.#publish(patch);
    try {
      if (prepare) await prepare(request);
      if (!request.isCurrent() || !this.#state.selected.length) return;
      await this.#afterWrites(request);
      if (!request.isCurrent()) return;
      const replies = await Promise.allSettled(
        this.#state.selected.map((id) => this.#readTarget(id, request)),
      );
      if (request.isCurrent())
        this.#publish(observations(this.#state, replies));
    } catch (error) {
      if (request.isCurrent()) this.#unavailable(error);
    } finally {
      if (request.isCurrent()) {
        request.finish();
        const toggle = this.#powerRequested;
        this.#powerRequested = false;
        this.#publish({ loading: false });
        if (toggle && summarize(this.state).total) this.togglePower();
      }
    }
  }
  async #readTarget(id, request) {
    try {
      return await this.#gateway.state(id, { signal: request.signal });
    } catch (error) {
      if (request.isCurrent() && isAuthError(error)) this.#deny(error);
      throw error;
    }
  }
  #unavailable(error) {
    if (isAuthError(error)) return this.#deny(error);
    const text = describeError(error);
    if (this.#state.authentication !== Access.signedIn) {
      this.#publish({
        reconnect: true,
        loginMessage: { text, error: true },
        authentication: Access.signedOut,
      });
      return;
    }
    const failed = Object.fromEntries(
      selectedDevices(this.#state).map((id) => [id, text]),
    );
    this.#publish({ failed, stale: !!this.#state.confirmed });
  }
  togglePower() {
    if (this.#state.selected.length) {
      if (!this.#state.loading)
        return this.command({ on: !summarize(this.state).on });
      this.#powerRequested = true;
    }
  }
  command(changes, { swatch = null } = {}) {
    const { authentication, selected, loading } = this.#state;
    if (loading || !selected.length || authentication !== Access.signedIn)
      return;
    const intent = { changes, swatch, selected };
    if (this.#active) return this.#queue.put(intent);
    this.#read.cancel();
    return this.#apply(intent);
  }
  #apply(intent) {
    const batch = new CommandBatch(this.#state, intent);
    this.#active = batch;
    this.#publish(batch.start);
    return batch.run(
      (id, command) => this.#send(batch, id, command),
      () => this.#release(batch),
    );
  }
  async #send(batch, id, command) {
    if (this.#active !== batch) return;
    let problem = null;
    try {
      const failures = await this.#gateway.command(id, command);
      problem = Object.hasOwn(failures, id)
        ? failures[id]
        : (Object.values(failures)[0] ?? null);
    } catch (error) {
      if (this.#active !== batch) return;
      if (isAuthError(error)) return this.#deny(error);
      problem = describeError(error);
    }
    if (
      batch === this.#active &&
      batch.intent.selected === this.#state.selected
    )
      this.#publish(batch.settle(this.#state, id, problem));
  }
  #release(batch) {
    if (batch !== this.#active) return;
    this.#active = undefined;
    const next = this.#queue.take();
    this.#publish(
      this.#state.selected === batch.intent.selected ? batch.result() : {},
    );
    if (!next) return;
    if (this.#active || next.intent.selected !== this.#state.selected)
      next.resolve();
    else this.#apply(next.intent).then(next.resolve, next.reject);
  }
}
