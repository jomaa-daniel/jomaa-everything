import {
  deviceIds,
  selectedDevices,
  summarize,
  refreshSelection,
} from "./selection.mjs";
import { CommandBatch, QueuedCommand } from "./commands.mjs";
import {
  serverDetail,
  requestFailure,
  reportedFailure,
  isAuthError,
} from "./feedback.mjs";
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
  signedIn: Symbol(),
  signedOut: Symbol(),
  checking: Symbol(),
  signingIn: Symbol(),
});
const clearMessage = Object.freeze({ text: "", error: false });

function clearView(selected) {
  return {
    selected,
    confirmed: null,
    failed: {},
    stale: false,
    color: null,
    swatch: null,
    announcement: "",
    loading: selected.length > 0,
  };
}
function emptySession(authentication, session, loginMessage = clearMessage) {
  return {
    ...clearView([]),
    authentication,
    session,
    loginMessage,
    targets: new Map(),
    targetsLoaded: false,
    reconnect: false,
  };
}

function sameMembers(a, b) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

async function observe(gateway, { targets, selected }, signal, deny) {
  const replies = await Promise.all(
    selected.map(async (id) => {
      const members = deviceIds(targets, id);
      try {
        const { devices, failed } = await gateway.state(id, { signal });
        return { members, devices, failed };
      } catch (error) {
        if (isAuthError(error) && !signal.aborted) deny(error);
        return { members, error };
      }
    }),
  );
  if (replies.every((reply) => reply.error)) throw replies[0].error;
  const confirmed = new Map(),
    problems = new Map();
  for (const { members, devices, failed, error } of replies) {
    for (const id of members) {
      if (error) problems.set(id, requestFailure(error));
      else {
        if (Object.hasOwn(devices, id)) confirmed.set(id, devices[id]);
        if (Object.hasOwn(failed, id))
          problems.set(id, reportedFailure(failed[id]));
      }
    }
  }
  return {
    confirmed: Object.fromEntries(confirmed),
    failed: Object.fromEntries(problems),
    stale: false,
  };
}

export class LightsController {
  #state = emptySession(Access.checking, 0);
  #gateway;
  #read;
  #active;
  #idle;
  #queue = new QueuedCommand();
  #toggle = false;
  #listeners = new Set();
  constructor({ gateway, requests }) {
    this.#gateway = gateway;
    this.#read = requests.operation();
  }
  get state() {
    const { confirmed, failed: issues, ...page } = this.#state;
    const devices = confirmed && { ...confirmed };
    const busy = !!this.#active;
    const pending =
      busy && this.#active.intent.selected === page.selected
        ? this.#active.preview(devices)
        : new Set();
    const failed = Object.fromEntries(
      Object.entries(issues).map(([id, issue]) => [id, issue.text]),
    );
    return {
      ...page,
      devices,
      pending,
      busy,
      failed,
      problem: (id) => issues[id]?.reason,
    };
  }
  subscribe(listener) {
    listener(this.state);
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #publish(patch) {
    this.#state = { ...this.#state, ...patch };
    const state = this.state;
    for (const listener of this.#listeners) listener(state);
  }
  #newSession(access, message) {
    this.#read.cancel();
    this.#queue.clear();
    this.#active = undefined;
    this.#idle?.resolve();
    this.#idle = undefined;
    this.#toggle = false;
    this.#publish(emptySession(access, this.#state.session + 1, message));
  }
  #deny(error) {
    const refusal = error.status === 403 && serverDetail(error);
    const expired = this.#state.authentication === Access.signedIn;
    this.#newSession(Access.signedOut, {
      text: refusal || (expired ? "Your session ended. Sign in again." : ""),
      error: !!refusal,
    });
  }
  async signIn(credentials) {
    if (this.#state.authentication !== Access.signedOut) return false;
    this.#publish({
      authentication: Access.signingIn,
      loading: false,
      loginMessage: clearMessage,
      reconnect: false,
    });
    const accepted = await this.#read.run(
      (signal) => this.#gateway.signIn(credentials, { signal }),
      () => true,
      (error) =>
        this.#publish({
          authentication: Access.signedOut,
          loginMessage: { error: true, text: requestFailure(error).text },
        }),
    );
    if (!accepted) return false;
    this.#newSession(Access.signedIn);
    await this.refresh();
    return this.#state.authentication === Access.signedIn;
  }
  #selection(selected, targets = this.#state.targets) {
    if (
      sameMembers(selected, this.#state.selected) &&
      sameMembers(
        selectedDevices({ selected, targets }),
        selectedDevices(this.#state),
      )
    )
      return;
    this.#queue.clear();
    this.#toggle = false;
    return clearView(selected);
  }
  async select(ids) {
    if (this.#state.authentication !== Access.signedIn) return;
    const patch = this.#selection(
      [...new Set(ids)].filter((id) => this.#state.targets.has(id)),
    );
    if (patch) return this.#load(patch);
  }
  async refresh(background = false) {
    if (
      this.#state.authentication === Access.signingIn ||
      (background && (this.#active || this.#state.loading))
    )
      return;
    return this.#load(
      { loading: !background, reconnect: false },
      async (signal) => {
        if (!background) await this.#gateway.prepare({ signal });
        signal.throwIfAborted();
        const targets = await this.#gateway.targets({ signal });
        signal.throwIfAborted();
        const { inventory, selected } = refreshSelection(this.#state, targets);
        this.#publish({
          ...this.#selection(selected, inventory),
          targets: inventory,
          targetsLoaded: true,
          authentication: Access.signedIn,
        });
      },
    );
  }
  #load(patch, prepare) {
    return this.#read.run(
      async (signal) => {
        this.#publish(patch);
        if (this.#idle) {
          const cancelled = Promise.withResolvers();
          signal.addEventListener("abort", cancelled.resolve, { once: true });
          try {
            await Promise.race([this.#idle.promise, cancelled.promise]);
          } finally {
            signal.removeEventListener("abort", cancelled.resolve);
          }
        }
        signal.throwIfAborted();
        if (prepare) await prepare(signal);
        signal.throwIfAborted();
        if (this.#state.selected.length)
          return observe(this.#gateway, this.#state, signal, (error) =>
            this.#deny(error),
          );
      },
      (result) => {
        if (result) this.#publish(result);
      },
      (error) => this.#failure(error),
      () => {
        const toggle = this.#toggle;
        this.#toggle = false;
        this.#publish({ loading: false });
        if (toggle && summarize(this.state).total) this.togglePower();
      },
    );
  }
  #failure(error) {
    if (isAuthError(error)) return this.#deny(error);
    const issue = requestFailure(error);
    if (this.#state.authentication !== Access.signedIn)
      return this.#publish({
        authentication: Access.signedOut,
        reconnect: true,
        loginMessage: { error: true, text: issue.text },
      });
    const failed = Object.fromEntries(
      selectedDevices(this.#state).map((id) => [id, issue]),
    );
    this.#publish({ failed, stale: !!this.#state.confirmed });
  }
  togglePower() {
    if (!this.#state.selected.length) return;
    if (this.#state.loading) this.#toggle = true;
    else return this.command({ on: !summarize(this.state).on });
  }
  command(changes, { swatch = null } = {}) {
    const { authentication, selected, loading } = this.#state;
    if (loading || !selected.length || authentication !== Access.signedIn)
      return;
    const intent = { changes: { ...changes }, selected, swatch };
    if (this.#active) return this.#queue.put(intent);
    this.#read.cancel();
    this.#idle = Promise.withResolvers();
    return this.#apply(intent);
  }
  async #apply(intent, previous) {
    const batch = new CommandBatch(this.#state, intent);
    this.#active = batch;
    this.#publish({ ...previous, ...batch.start(this.#state.failed) });
    const current = () =>
      this.#active === batch && this.#state.selected === intent.selected;
    await batch.run(
      this.#gateway,
      (id, projection, issue) => {
        if (!current()) return;
        if (issue)
          this.#publish({ failed: { ...this.#state.failed, [id]: issue } });
        else
          this.#publish(
            projection
              ? { confirmed: { ...this.#state.confirmed, [id]: projection } }
              : {},
          );
      },
      (error) => {
        if (this.#active === batch) this.#deny(error);
      },
    );
    if (this.#active !== batch) return;
    const result = current() ? batch.result() : {};
    const next = this.#queue.take();
    if (next && next.intent.selected === this.#state.selected) {
      this.#apply(next.intent, result).then(next.resolve, next.reject);
      return;
    }
    next?.resolve();
    this.#active = undefined;
    this.#idle.resolve();
    this.#idle = undefined;
    this.#publish(result);
  }
}
