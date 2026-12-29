import { permissions } from "./ui/access.js";
import { ScopeId, refusal } from "../dist/access/protocol.js";
import { accessDenied } from "./json-client.js";
export { activityFilters } from "./ui/cameras/history.js";
import { CameraHistory, allActivity, emptyHistory } from "./ui/cameras/history.js";
export const CameraPhase = Object.freeze({
  inactive: Symbol(),
  checking: Symbol(),
  ready: Symbol(),
  signedOut: Symbol(),
  unavailable: Symbol(),
});

function initialState() {
  return {
    phase: CameraPhase.inactive,
    notice: "",
    authBusy: false,
    inventory: null,
    owner: false,
    history: emptyHistory(),
    filter: allActivity,
    recording: null,
    recordingError: null,
  };
}

export class CameraController {
  #state = initialState();
  #history;
  #scope;
  #access;
  #inventory;
  #gateway;
  #clock;
  #render;
  #timer;
  constructor({ gateway, clock, requests, render }) {
    this.#gateway = gateway;
    this.#scope = requests;
    this.#clock = clock;
    this.#render = render;
    this.#inventory = requests.operation();
    this.#access = requests.operation();
    this.#history = new CameraHistory({
      gateway,
      clock,
      requests,
      read: () => ({ ...this.#state, canBrowse: this.#ready() }),
      emit: (patch) => this.#update(patch),
      expire: (error) => this.#denied(error),
    });
  }
  #update(patch) {
    this.#state = { ...this.#state, ...patch };
    const { filter, ...state } = this.#state;
    this.#render({
      ...state,
      kind: filter.value,
      activity: this.#history.visible(),
      playbackAvailable: this.#history.canPlay(),
    });
  }
  #ready() {
    return this.#state.phase === CameraPhase.ready && !this.#state.authBusy;
  }
  #cancelPolling() {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  #schedule() {
    this.#cancelPolling();
    if (!this.#ready()) return;
    this.#timer = this.#clock.setTimeout(
      () => this.refresh(false),
      this.#state.inventory.playback.refreshSeconds * 1000,
    );
  }
  #replaceSession(patch) {
    this.#scope.reset();
    this.#cancelPolling();
    this.#update({ ...initialState(), ...patch });
  }
  #signedOut(notice = "Sign in to view cameras.") {
    this.#replaceSession({ phase: CameraPhase.signedOut, notice });
  }
  #denied(error) {
    if (!accessDenied(error)) return false;
    this.#signedOut(error.message);
    return true;
  }
  start() {
    if (this.#state.phase !== CameraPhase.inactive) return;
    this.#update({ phase: CameraPhase.checking });
    return this.refresh();
  }
  stop() {
    const { history, filter } = this.#state;
    this.#replaceSession({ filter, history: emptyHistory(history.cameraId, history.before) });
  }
  signIn(credentials) {
    if (this.#state.phase !== CameraPhase.signedOut || this.#state.authBusy) return;
    this.#update({ authBusy: true });
    return this.#access.run(
      (signal) => this.#gateway.signIn(credentials, { signal }),
      () => {
        this.#update({ authBusy: false, notice: "", phase: CameraPhase.checking });
        return this.refresh();
      },
      (error) => this.#update({ notice: error.message, authBusy: false }),
    );
  }
  signOut() {
    if (!this.#ready()) return;
    this.#scope.reset();
    this.#cancelPolling();
    this.#update({ authBusy: true, history: { ...this.#state.history, loading: false } });
    return this.#access.run(
      (signal) => this.#gateway.signOut({ signal }),
      () => this.#signedOut(),
      (error) => {
        if (this.#denied(error)) return;
        this.#update({ notice: error.message, authBusy: false });
        this.#schedule();
      },
    );
  }
  refresh(refreshHistory = true) {
    if ([CameraPhase.inactive, CameraPhase.signedOut].includes(this.#state.phase) || this.#state.authBusy) return;
    this.#cancelPolling();
    return this.#inventory.run(
      (signal) => this.#gateway.readSession({ signal }),
      async (actor, request) => {
        const { owner, cameras } = permissions(actor);
        if (!cameras) return this.#signedOut(refusal(ScopeId.Cameras));
        const inventory = await this.#gateway.readInventory({ signal: request.signal });
        if (!request.isCurrent()) return;
        this.#update({ phase: CameraPhase.ready, notice: "", owner, inventory, ...this.#history.reconcile(inventory) });
        if (refreshHistory || !this.#state.history.loading) void this.#history.load();
        this.#schedule();
      },
      (error) => {
        if (!this.#denied(error))
          this.#update({
            notice: error.message,
            phase: this.#state.inventory ? CameraPhase.ready : CameraPhase.unavailable,
          });
        this.#schedule();
      },
    );
  }
  selectCamera(id) {
    if (id !== this.#state.history.cameraId) return this.#history.change(id, null);
  }
  setKind(kind) {
    this.#history.setKind(kind);
  }
  older() {
    return this.#history.older();
  }
  latest() {
    return this.#history.change(this.#state.history.cameraId, null);
  }
  playClip(item) {
    this.#history.playClip(item);
  }
  playRange(start, duration) {
    this.#history.playRange(start, duration);
  }
  closeRecording() {
    this.#update({ recording: null });
  }
}
