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

function page(cameraId = null, before = null, available = null) {
  return { cameraId, before, available, result: null, error: null, loading: false };
}

function decode({ cameraId, before }, result) {
  const message = responses.get(result?.state);
  const available = result?.state === HistoryState.Ready;
  const valid = (item) =>
    available &&
    item?.camera === cameraId &&
    Number.isFinite(item.start) &&
    kinds.some((option) => option.matches(item));
  if (
    message === undefined ||
    !Array.isArray(result.items) ||
    !result.items.every(valid) ||
    !(result.before === null || Number.isFinite(result.before))
  )
    return { ...page(cameraId, before, false), error: "Invalid camera history." };
  return { ...page(cameraId, before, available), result, message, next: available ? result.before : null };
}

export class CameraHistory {
  #filter = allActivity;
  #page = page();
  #recording = null;
  #error = null;
  #read;
  #gateway;
  #clock;
  #render;
  #expire;
  #inventory;
  #home;
  constructor({ requests, gateway, clock }, render, expire) {
    this.#read = requests.operation();
    this.#gateway = gateway;
    this.#clock = clock;
    this.#render = render;
    this.#expire = expire;
  }
  get #camera() {
    return this.#inventory?.cameras.find((camera) => camera.id === this.#page.cameraId);
  }
  get #activity() {
    return this.#page.result?.items.filter(this.#filter.matches) ?? [];
  }
  get #playable() {
    return !!this.#camera?.configured && this.#page.available !== false;
  }
  snapshot(ready) {
    return {
      history: this.#page,
      recording: this.#recording,
      recordingError: this.#error,
      kind: this.#filter.value,
      activity: this.#activity,
      playbackAvailable: ready && this.#playable,
    };
  }
  #reset(next) {
    this.#read.cancel();
    this.#page = next;
    this.#recording = null;
    this.#error = null;
  }
  stop(remember) {
    this.#inventory = undefined;
    if (!remember) {
      this.#filter = allActivity;
      this.#home = undefined;
    }
    this.#reset(remember ? page(this.#page.cameraId, this.#page.before) : page());
  }
  pause() {
    this.#read.cancel();
    this.#page = { ...this.#page, loading: false };
  }
  refresh(inventory, force) {
    // Remembered camera IDs and history cursors belong to a single home.
    const home = inventory.node?.id;
    if (this.#home !== home) this.stop(false);
    this.#home = home;
    const previous = this.#camera;
    this.#inventory = inventory.monitoring?.enabled ? inventory : undefined;
    const selected = this.#camera;
    if (!selected || (previous && previous.configured !== selected.configured))
      this.#reset(page(selected?.id ?? inventory.cameras[0]?.id));
    if (!this.#camera || (!force && this.#page.loading)) return this.#render();
    return this.#load();
  }
  #load() {
    const { cameraId, before } = this.#page;
    this.#page = { ...this.#page, loading: true, error: null };
    this.#render();
    return this.#read.run(
      (signal) => this.#gateway.readHistory(cameraId, before, { signal }),
      (result) => {
        const next = decode(this.#page, result);
        if (next.available) this.#page = next;
        else this.#reset(next);
        this.#render();
      },
      (error) => {
        if (this.#expire(error)) return;
        this.#page = { ...page(cameraId, before, this.#page.available), error: error.message };
        this.#render();
      },
    );
  }
  select(id) {
    if (id === this.#page.cameraId || !this.#inventory?.cameras.some((camera) => camera.id === id)) return;
    this.#reset(page(id));
    return this.#load();
  }
  paginate(older) {
    const { cameraId, before, next, available } = this.#page;
    if (!this.#camera || (older ? !(next > 0) : before === null)) return;
    this.#page = page(cameraId, older ? next : null, available);
    this.#error = null;
    return this.#load();
  }
  setKind(value) {
    const filter = activityFilters.find((option) => option.value === value);
    if (!filter || !this.#camera) return;
    this.#filter = filter;
    this.#render();
  }
  closeRecording() {
    this.#recording = null;
    this.#render();
  }
  #play(src, label, start) {
    this.#recording = { src, label, start };
    this.#error = null;
    this.#render();
  }
  playClip(item) {
    if (this.#playable && item?.clip && this.#activity.includes(item)) this.#play(item.clip, item.label, item.start);
  }
  playRange(start, duration) {
    if (!this.#playable) return;
    const end = start + duration;
    if (!Number.isFinite(start) || start < 0 || end > this.#clock.now() / 1000)
      this.#error = "Choose a recording time in the past.";
    else if (!Number.isFinite(duration) || duration <= 0 || duration > this.#inventory.monitoring.maxClipSeconds)
      this.#error = "Choose a clip length within the allowed range.";
    else return this.#play(this.#gateway.recordingUrl(this.#page.cameraId, start, end), "Recording", start);
    this.#render();
  }
}
