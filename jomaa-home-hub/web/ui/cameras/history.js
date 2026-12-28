const historyReady = "ready";
export const emptyHistory = (cameraId = null, before = null) => ({
  cameraId,
  before,
  loading: false,
  available: null,
  result: null,
  error: null,
});
export class CameraHistory {
  #operation;
  #gateway;
  #clock;
  #emit;
  #expire;
  #current;
  constructor({ requests, gateway, clock, read, emit, expire }) {
    this.#operation = requests.operation();
    this.#gateway = gateway;
    this.#clock = clock;
    this.#current = read;
    this.#emit = emit;
    this.#expire = expire;
  }
  reconcile(inventory) {
    const { history, inventory: previous } = this.#current();
    const selected = inventory.cameras.find(({ id }) => id === history.cameraId);
    const original = previous?.cameras.find(({ id }) => id === history.cameraId);
    if (inventory.monitoring?.enabled && selected && (!original || original.configured === selected.configured))
      return {};
    this.#operation.cancel();
    return {
      history: emptyHistory(selected?.id ?? inventory.cameras[0]?.id ?? null),
      recording: null,
      recordingError: null,
    };
  }
  canBrowse() {
    const { canBrowse, history, inventory } = this.#current();
    return canBrowse && Boolean(inventory.monitoring?.enabled) && history.cameraId !== null;
  }
  canPlay() {
    const { history, inventory } = this.#current();
    return (
      this.canBrowse() &&
      history.available !== false &&
      inventory.cameras.some((camera) => camera.id === history.cameraId && camera.configured)
    );
  }
  change(cameraId, before) {
    if (!this.canBrowse()) return;
    const current = this.#current();
    if (!current.inventory.cameras.some((camera) => camera.id === cameraId)) return;
    const same = cameraId === current.history.cameraId;
    if (same && current.history.before === before) return;
    this.#operation.cancel();
    const history = emptyHistory(cameraId, before);
    if (same) history.available = current.history.available;
    this.#emit({ history, recording: same ? current.recording : null, recordingError: null });
    return this.load();
  }
  older() {
    const { history } = this.#current();
    if (history.result?.state === historyReady && history.result.before > 0)
      return this.change(history.cameraId, history.result.before);
  }
  async load() {
    if (!this.canBrowse()) return;
    const { history } = this.#current();
    const read = this.#operation.begin();
    this.#emit({ history: { ...history, loading: true, error: null } });
    try {
      const result = await this.#gateway.readHistory(history.cameraId, history.before, { signal: read.signal });
      if (!read.isCurrent()) return;
      const available = result.state === historyReady;
      this.#emit({
        history: { ...history, result, available, error: null, loading: false },
        ...(!available && { recording: null, recordingError: null }),
      });
    } catch (error) {
      if (read.isCurrent() && !this.#expire(error))
        this.#emit({ history: { ...history, result: null, error: error.message, loading: false } });
    } finally {
      read.finish();
    }
  }
  playClip(id, kind) {
    if (!this.canPlay()) return;
    const item = this.#current().history.result?.items.find((item) => item.id === id && item.kind === kind);
    if (item?.clip)
      this.#emit({ recording: { src: item.clip, label: item.label, start: item.start }, recordingError: null });
  }
  playRange(start, duration) {
    if (!this.canPlay()) return;
    const { inventory, history } = this.#current();
    const end = start + duration;
    if (!Number.isFinite(start) || end > this.#clock.now() / 1000)
      return this.#emit({ recordingError: "Choose a recording time in the past." });
    if (!Number.isFinite(duration) || duration <= 0 || duration > inventory.monitoring.maxClipSeconds)
      return this.#emit({ recordingError: "Choose a clip length within the allowed range." });
    const src = this.#gateway.recordingUrl(history.cameraId, start, end);
    this.#emit({ recording: { src, label: "Recording", start }, recordingError: null });
  }
}
