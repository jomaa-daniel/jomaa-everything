import { ActivityType, HistoryState } from "../../../dist/video/protocol.js";
const activity = (value, label) => ({ value, label, matches: (item) => item.kind === value });
const kinds = [activity(ActivityType.Object, "Objects"), activity(ActivityType.Motion, "Motion")];
export const allActivity = { value: "all", label: "All activity", matches: () => true };
export const activityFilters = [allActivity, ...kinds];
const responses = new Map([
  [HistoryState.Ready, ""],
  [HistoryState.Unconfigured, "Connect this camera to see motion and recordings."],
  [HistoryState.Disabled, "Motion detection and recording are disabled for this camera."],
]);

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
  setKind(value) {
    const filter = activityFilters.find((option) => option.value === value);
    if (filter && this.canBrowse()) this.#emit({ filter });
  }
  visible() {
    const { history, filter } = this.#current();
    return history.result?.items.filter(filter.matches) ?? [];
  }
  older() {
    const { history } = this.#current();
    if (history.next > 0) return this.change(history.cameraId, history.next);
  }
  load() {
    if (!this.canBrowse()) return;
    const { history } = this.#current();
    this.#emit({ history: { ...history, loading: true, error: null } });
    return this.#operation.run(
      (signal) => this.#gateway.readHistory(history.cameraId, history.before, { signal }),
      (result) => {
        const message = responses.get(result?.state);
        const available = result?.state === HistoryState.Ready;
        if (
          message === undefined ||
          !Array.isArray(result.items) ||
          (result.before !== null && !Number.isFinite(result.before)) ||
          result.items.some(
            (item) =>
              !available ||
              item?.camera !== history.cameraId ||
              !Number.isFinite(item.start) ||
              !kinds.some((kind) => kind.matches(item)),
          )
        ) {
          this.#emit({
            history: {
              ...emptyHistory(history.cameraId, history.before),
              available: false,
              error: "Invalid camera history.",
            },
            recording: null,
            recordingError: null,
          });
          return;
        }
        const next = available ? result.before : null;
        this.#emit({
          history: { ...history, result, available, next, message, error: null, loading: false },
          ...(!available && { recording: null, recordingError: null }),
        });
      },
      (error) => {
        if (!this.#expire(error))
          this.#emit({ history: { ...history, result: null, next: null, error: error.message, loading: false } });
      },
    );
  }
  playClip(item) {
    if (!this.canPlay() || !this.visible().includes(item)) return;
    if (item?.clip)
      this.#emit({ recording: { src: item.clip, label: item.label, start: item.start }, recordingError: null });
  }
  playRange(start, duration) {
    if (!this.canPlay()) return;
    const { inventory, history } = this.#current();
    const end = start + duration;
    if (!Number.isFinite(start) || start < 0 || end > this.#clock.now() / 1000)
      return this.#emit({ recordingError: "Choose a recording time in the past." });
    if (!Number.isFinite(duration) || duration <= 0 || duration > inventory.monitoring.maxClipSeconds)
      return this.#emit({ recordingError: "Choose a clip length within the allowed range." });
    const src = this.#gateway.recordingUrl(history.cameraId, start, end);
    this.#emit({ recording: { src, label: "Recording", start }, recordingError: null });
  }
}
