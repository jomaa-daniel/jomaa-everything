import { CameraHistory, emptyHistory } from "./ui/cameras/history.js";
export const CameraPhase = Object.freeze({
  inactive: "inactive",
  checking: "checking",
  ready: "ready",
  signedOut: "signed-out",
  unavailable: "unavailable",
});
const cameraAccess = "cameras";

function initialState() {
  return {
    phase: CameraPhase.inactive,
    notice: "",
    authBusy: false,
    inventory: null,
    owner: false,
    history: emptyHistory(),
    kind: "all",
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
    this.#render({ ...this.#state, playbackAvailable: this.#history.canPlay() });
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
    if (error.status !== 401 && error.status !== 403) return false;
    this.#signedOut(error.message);
    return true;
  }
  start() {
    if (this.#state.phase !== CameraPhase.inactive) return;
    this.#update({ phase: CameraPhase.checking });
    return this.refresh();
  }
  stop() {
    const { history, kind } = this.#state;
    this.#replaceSession({ kind, history: emptyHistory(history.cameraId, history.before) });
  }
  async signIn(credentials) {
    if (this.#state.phase !== CameraPhase.signedOut || this.#state.authBusy) return;
    const request = this.#access.begin();
    this.#update({ authBusy: true });
    try {
      await this.#gateway.signIn(credentials, { signal: request.signal });
      if (!request.isCurrent()) return;
      this.#update({ authBusy: false, notice: "", phase: CameraPhase.checking });
      await this.refresh();
    } catch (error) {
      if (request.isCurrent()) this.#update({ notice: error.message, authBusy: false });
    } finally {
      request.finish();
    }
  }
  async signOut() {
    if (!this.#ready()) return;
    this.#scope.reset();
    this.#cancelPolling();
    const request = this.#access.begin();
    this.#update({ authBusy: true, history: { ...this.#state.history, loading: false } });
    try {
      await this.#gateway.signOut({ signal: request.signal });
      if (request.isCurrent()) this.#signedOut();
    } catch (error) {
      if (request.isCurrent() && !this.#denied(error)) {
        this.#update({ notice: error.message, authBusy: false });
        this.#schedule();
      }
    } finally {
      request.finish();
    }
  }
  async refresh(refreshHistory = true) {
    if ([CameraPhase.inactive, CameraPhase.signedOut].includes(this.#state.phase) || this.#state.authBusy) return;
    this.#cancelPolling();
    const request = this.#inventory.begin();
    const options = { signal: request.signal };
    try {
      const session = await this.#gateway.readSession(options);
      if (!request.isCurrent()) return;
      if (!session.scopes.includes(cameraAccess))
        return this.#signedOut("Your account does not have access to Cameras. Ask the hub owner to grant it.");
      const inventory = await this.#gateway.readInventory(options);
      if (!request.isCurrent()) return;
      this.#update({
        phase: CameraPhase.ready,
        notice: "",
        owner: session.owner,
        inventory,
        ...this.#history.reconcile(inventory),
      });
      if (refreshHistory || !this.#state.history.loading) void this.#history.load();
    } catch (error) {
      if (request.isCurrent() && !this.#denied(error))
        this.#update({
          notice: error.message,
          phase: this.#state.inventory ? CameraPhase.ready : CameraPhase.unavailable,
        });
    } finally {
      if (request.isCurrent()) this.#schedule();
      request.finish();
    }
  }
  selectCamera(id) {
    if (id !== this.#state.history.cameraId) return this.#history.change(id, null);
  }
  setKind(kind) {
    if (this.#history.canBrowse()) this.#update({ kind });
  }
  older() {
    return this.#history.older();
  }
  latest() {
    return this.#history.change(this.#state.history.cameraId, null);
  }
  playClip(id, kind) {
    this.#history.playClip(id, kind);
  }
  playRange(start, duration) {
    this.#history.playRange(start, duration);
  }
  closeRecording() {
    this.#update({ recording: null });
  }
}
