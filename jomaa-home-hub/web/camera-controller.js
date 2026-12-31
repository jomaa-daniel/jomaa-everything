import { permissions } from "./ui/access.js";
import { ScopeId, refusal } from "../dist/access/protocol.js";
import { accessDenied } from "./json-client.js";
import { CameraHistory } from "./ui/cameras/history.js";
export { activityFilters } from "./ui/cameras/history.js";

export const CameraPhase = Object.freeze({
  inactive: Symbol(),
  checking: Symbol(),
  ready: Symbol(),
  signedOut: Symbol(),
  unavailable: Symbol(),
});
function session(phase, notice = "") {
  return { phase, notice, inventory: null, owner: false, authBusy: false };
}
export class CameraController {
  #state = session(CameraPhase.inactive);
  #history;
  #load;
  #auth;
  #services;
  #timer;
  constructor(services) {
    this.#services = services;
    this.#load = services.requests.operation();
    this.#auth = services.requests.operation();
    this.#history = new CameraHistory(
      services,
      () => this.#render(),
      (error) => this.#deny(error),
    );
  }
  get #ready() {
    return this.#state.phase === CameraPhase.ready && !this.#state.authBusy;
  }
  #render() {
    this.#services.render({ ...this.#state, ...this.#history.snapshot(this.#ready) });
  }
  #unschedule() {
    if (this.#timer !== undefined) this.#services.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  #schedule() {
    this.#unschedule();
    if (this.#ready)
      this.#timer = this.#services.clock.setTimeout(
        () => this.refresh(false),
        this.#state.inventory.playback.refreshSeconds * 1000,
      );
  }
  #end(phase, notice) {
    this.#unschedule();
    this.#services.requests.reset();
    this.#history.stop(phase === CameraPhase.inactive);
    this.#state = session(phase, notice);
    this.#render();
  }
  #deny(error) {
    if (!accessDenied(error)) return false;
    this.#end(CameraPhase.signedOut, error.message);
    return true;
  }
  start() {
    if (this.#state.phase !== CameraPhase.inactive) return;
    return this.#check();
  }
  #check() {
    this.#state = session(CameraPhase.checking);
    this.#render();
    return this.refresh();
  }
  stop() {
    this.#end(CameraPhase.inactive);
  }
  signIn(credentials) {
    if (this.#state.phase !== CameraPhase.signedOut || this.#state.authBusy) return;
    return this.#authenticate(
      (signal) => this.#services.gateway.signIn(credentials, { signal }),
      () => this.#check(),
    );
  }
  signOut() {
    if (!this.#ready) return;
    this.#unschedule();
    this.#load.cancel();
    this.#history.pause();
    return this.#authenticate(
      (signal) => this.#services.gateway.signOut({ signal }),
      () => this.#end(CameraPhase.signedOut, "Sign in to view cameras."),
    );
  }
  #authenticate(send, accept) {
    this.#state.authBusy = true;
    this.#render();
    return this.#auth.run(send, accept, (error) => {
      if (this.#state.inventory && this.#deny(error)) return;
      this.#state.authBusy = false;
      this.#state.notice = error.message;
      this.#render();
      this.#schedule();
    });
  }
  refresh(force = true) {
    const { phase, authBusy } = this.#state;
    if (authBusy || phase === CameraPhase.inactive || phase === CameraPhase.signedOut) return;
    this.#unschedule();
    const { gateway } = this.#services;
    return this.#load.run(
      (signal) => gateway.readSession({ signal }),
      async (actor, request) => {
        const { owner, cameras } = permissions(actor);
        if (!cameras) return this.#end(CameraPhase.signedOut, refusal(ScopeId.Cameras));
        const inventory = await gateway.readInventory({ signal: request.signal });
        if (!request.isCurrent()) return;
        this.#state = { ...session(CameraPhase.ready), owner, inventory };
        void this.#history.refresh(inventory, force);
      },
      (error) => {
        if (this.#deny(error)) return;
        if (!this.#state.inventory) this.#state.phase = CameraPhase.unavailable;
        this.#state.notice = error.message;
        this.#render();
      },
      () => this.#schedule(),
    );
  }
  selectCamera(id) {
    if (this.#ready) return this.#history.select(id);
  }
  setKind(kind) {
    if (this.#ready) this.#history.setKind(kind);
  }
  older() {
    if (this.#ready) return this.#history.paginate(true);
  }
  latest() {
    if (this.#ready) return this.#history.paginate(false);
  }
  playClip(item) {
    if (this.#ready) this.#history.playClip(item);
  }
  playRange(start, duration) {
    if (this.#ready) this.#history.playRange(start, duration);
  }
  closeRecording() {
    this.#history.closeRecording();
  }
}
