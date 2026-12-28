const initialHistory = (cameraId = null, before = null) => ({
  cameraId,
  before,
  loading: false,
  available: null,
  result: null,
  error: null,
});

const initialState = () => ({
  phase: "inactive",
  notice: "",
  authBusy: false,
  inventory: null,
  owner: false,
  history: initialHistory(),
  kind: "all",
  recording: null,
  recordingError: null,
});

const denied = (error) => error.status === 401 || error.status === 403;
const signInNotice = "Sign in to view cameras.";

/** Owns camera session, activity selection and polling for one page. */
export class CameraController {
  #gateway;
  #clock;
  #requests;
  #render;
  #timer = null;
  #state = initialState();

  constructor({ gateway, clock, requests, render }) {
    this.#gateway = gateway;
    this.#clock = clock;
    this.#requests = requests;
    this.#render = render;
  }

  #change(fields) {
    this.#state = { ...this.#state, ...fields };
    this.#render({ ...this.#state, playbackAvailable: this.#canPlay() });
  }

  start() {
    if (this.#state.phase !== "inactive") return;
    this.#change({ phase: "checking" });
    return this.refresh();
  }

  stop() {
    const { history, kind } = this.#state;
    this.#reset();
    this.#change({ ...initialState(), history: initialHistory(history.cameraId, history.before), kind });
  }

  #reset() {
    this.#requests.reset();
    this.#stopPolling();
  }

  #stopPolling() {
    if (this.#timer !== null) this.#clock.clearTimeout(this.#timer);
    this.#timer = null;
  }

  #scheduleRefresh() {
    if (this.#state.phase !== "ready" || this.#state.authBusy) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      void this.refresh(false);
    }, this.#state.inventory.playback.refreshSeconds * 1000);
  }

  #signedOut(message = signInNotice) {
    this.#reset();
    this.#change({ ...initialState(), phase: "signed-out", notice: message });
  }

  async signIn(credentials) {
    if (this.#state.phase !== "signed-out" || this.#state.authBusy) return;
    const request = this.#requests.begin("auth");
    this.#change({ authBusy: true });
    try {
      await this.#gateway.signIn(credentials, { signal: request.signal });
      if (!request.isCurrent()) return;
      this.#change({ authBusy: false, phase: "checking", notice: "" });
      await this.refresh();
    } catch (error) {
      if (request.isCurrent()) this.#change({ authBusy: false, notice: error.message });
    } finally {
      request.finish();
    }
  }

  async signOut() {
    if (this.#state.phase !== "ready" || this.#state.authBusy) return;
    this.#reset();
    const request = this.#requests.begin("auth");
    this.#change({ authBusy: true, history: { ...this.#state.history, loading: false } });
    try {
      await this.#gateway.signOut({ signal: request.signal });
      if (request.isCurrent()) this.#signedOut();
    } catch (error) {
      if (!request.isCurrent()) return;
      if (denied(error)) this.#signedOut(error.message);
      else {
        this.#change({ authBusy: false, notice: error.message });
        this.#scheduleRefresh();
      }
    } finally {
      request.finish();
    }
  }

  async refresh(refreshHistory = true) {
    const { phase, authBusy } = this.#state;
    if (phase === "inactive" || phase === "signed-out" || authBusy) return;
    this.#stopPolling();
    const request = this.#requests.begin("inventory");
    const options = { signal: request.signal };
    try {
      const session = await this.#gateway.readSession(options);
      if (!request.isCurrent()) return;
      if (!session.scopes.includes("cameras")) {
        this.#signedOut("Your account does not have access to Cameras. Ask the hub owner to grant it.");
        return;
      }
      const inventory = await this.#gateway.readInventory(options);
      if (!request.isCurrent()) return;
      this.#receiveInventory(session.owner, inventory);
      if (refreshHistory || !this.#state.history.loading) void this.#loadHistory();
    } catch (error) {
      if (!request.isCurrent()) return;
      if (denied(error)) this.#signedOut(error.message);
      else this.#change({ notice: error.message, phase: this.#state.inventory ? "ready" : "unavailable" });
    } finally {
      if (request.isCurrent()) this.#scheduleRefresh();
      request.finish();
    }
  }

  #receiveInventory(owner, inventory) {
    const { history } = this.#state;
    const selected = inventory.cameras.find(({ id }) => id === history.cameraId);
    const cameraId = selected?.id ?? inventory.cameras[0]?.id ?? null;
    const previous = this.#state.inventory?.cameras.find(({ id }) => id === history.cameraId);
    const sourceChanged = previous && selected && previous.configured !== selected.configured;
    const browsing = inventory.monitoring?.enabled && cameraId !== null;
    const resetHistory = cameraId !== history.cameraId || sourceChanged || !browsing;
    if (resetHistory) this.#requests.cancel("history");

    this.#change({
      phase: "ready",
      notice: "",
      owner,
      inventory,
      history: resetHistory ? initialHistory(cameraId) : history,
      recording: resetHistory ? null : this.#state.recording,
      recordingError: resetHistory ? null : this.#state.recordingError,
    });
  }

  #canBrowse() {
    const { phase, authBusy, inventory, history } = this.#state;
    return phase === "ready" && !authBusy && inventory.monitoring?.enabled && history.cameraId !== null;
  }

  #canPlay() {
    if (!this.#canBrowse() || this.#state.history.available === false) return false;
    return this.#state.inventory.cameras.some(
      ({ id, configured }) => id === this.#state.history.cameraId && configured,
    );
  }

  selectCamera(cameraId) {
    if (!this.#canBrowse() || !this.#state.inventory.cameras.some(({ id }) => id === cameraId)) return;
    if (cameraId !== this.#state.history.cameraId) return this.#changeHistory(cameraId, null);
  }

  setKind(kind) {
    if (this.#canBrowse()) this.#change({ kind });
  }

  older() {
    const { cameraId, result } = this.#state.history;
    if (this.#canBrowse() && result?.state === "ready" && result.before > 0)
      return this.#changeHistory(cameraId, result.before);
  }

  latest() {
    const { cameraId, before } = this.#state.history;
    if (this.#canBrowse() && before !== null) return this.#changeHistory(cameraId, null);
  }

  #changeHistory(cameraId, before) {
    this.#requests.cancel("history");
    const sameCamera = cameraId === this.#state.history.cameraId;
    const history = initialHistory(cameraId, before);
    if (sameCamera) history.available = this.#state.history.available;
    this.#change({ history, recording: sameCamera ? this.#state.recording : null, recordingError: null });
    return this.#loadHistory();
  }

  async #loadHistory() {
    if (!this.#canBrowse()) return;
    const { history } = this.#state;
    const request = this.#requests.begin("history");
    this.#change({ history: { ...history, loading: true, error: null } });
    try {
      const result = await this.#gateway.readHistory(history.cameraId, history.before, { signal: request.signal });
      if (!request.isCurrent()) return;
      const available = result.state === "ready";
      this.#change({
        history: { ...history, result, available, error: null, loading: false },
        recording: available ? this.#state.recording : null,
        recordingError: available ? this.#state.recordingError : null,
      });
    } catch (error) {
      if (!request.isCurrent()) return;
      if (denied(error)) this.#signedOut(error.message);
      else this.#change({ history: { ...history, result: null, error: error.message, loading: false } });
    } finally {
      request.finish();
    }
  }

  playClip(id, kind) {
    if (!this.#canPlay()) return;
    const item = this.#state.history.result?.items.find((item) => item.id === id && item.kind === kind);
    if (item?.clip)
      this.#change({ recording: { src: item.clip, label: item.label, start: item.start }, recordingError: null });
  }

  playRange(start, duration) {
    if (!this.#canPlay()) return;
    const end = start + duration;
    if (!Number.isFinite(start) || end > this.#clock.now() / 1000) {
      this.#change({ recordingError: "Choose a recording time in the past." });
      return;
    }
    if (!Number.isFinite(duration) || duration <= 0 || duration > this.#state.inventory.monitoring.maxClipSeconds) {
      this.#change({ recordingError: "Choose a clip length within the allowed range." });
      return;
    }
    const src = this.#gateway.recordingUrl(this.#state.history.cameraId, start, end);
    this.#change({ recording: { src, label: "Recording", start }, recordingError: null });
  }

  closeRecording() {
    this.#change({ recording: null });
  }
}
