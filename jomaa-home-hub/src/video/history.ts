import { isObject } from "../json.js";
import { CameraError, type MonitoringConfig } from "./config.js";
import { RecordingService, eventPath, motionPath, eventID } from "./recordings.js";
import { ActivityType, HistoryState } from "./protocol.js";
export function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Listing a recording and asking for its media share the same end time and duration limits. */
export function eventWindow(event: Readonly<Record<string, unknown>>, now: number, maximum: number) {
  const start = event["start_time"],
    finish = event["end_time"];
  if (!number(start) || start > now || (finish !== null && !number(finish))) return;
  const stop = Math.min(finish ?? now, start + maximum);
  return { start, finish, stop, available: event["has_clip"] === true && stop > start };
}

class Timeline {
  readonly #url: string;
  constructor(
    readonly camera: string,
    private readonly end: number,
    private readonly now: number,
    private readonly settings: MonitoringConfig["history"],
  ) {
    this.#url = "/api/cameras/" + encodeURIComponent(camera);
  }
  object(record: unknown) {
    if (!isObject(record) || record["camera"] !== this.camera) return [];
    const id = record["id"],
      label = record["label"];
    if (typeof id !== "string" || typeof label !== "string" || !eventID.test(id)) return [];
    const range = eventWindow(record, this.now, this.settings.maxClipSeconds);
    if (!range || range.start > this.end) return [];
    const resource = this.#url + "/events/" + encodeURIComponent(id);
    return [
      {
        id,
        label,
        kind: ActivityType.Object,
        camera: this.camera,
        start: range.start,
        end: range.finish,
        clip: range.available ? resource + "/clip.mp4" : null,
        clipSeconds: range.stop - range.start,
        snapshot: record["has_snapshot"] === true ? resource + "/snapshot.jpg" : null,
      },
    ];
  }
  motion(record: unknown) {
    if (!isObject(record) || record["camera"] !== this.camera) return [];
    const start = record["start_time"],
      strength = record["motion"];
    if (!number(start) || start > this.end || start >= this.now || !number(strength) || !strength) return [];
    const end = Math.min(start + this.settings.motionBucketSeconds, this.now);
    const recording = `${this.#url}/recordings/${start}`;
    return [
      {
        id: `motion-${start}`,
        kind: ActivityType.Motion,
        label: "Motion",
        camera: this.camera,
        start,
        end,
        clipSeconds: end - start,
        clip: `${recording}/${end}/clip.mp4`,
        snapshot: recording + "/snapshot.jpg",
      },
    ];
  }
}

export class ActivityHistory {
  constructor(
    private readonly config: MonitoringConfig,
    private readonly service: RecordingService,
    private readonly now: () => number,
  ) {}
  async history(id: string, before: string | null, signal: AbortSignal) {
    const end = before === null ? this.now() : Number(before);
    if (!number(end) || end > this.now()) throw new CameraError(400, "Invalid history time");
    const start = Math.max(0, end - this.config.history.lookbackHours * 3600);
    const params = { cameras: id, after: String(start), before: String(end) };
    const [events, motion] = await Promise.all([
      this.service.json(eventPath, { ...params, limit: String(this.config.history.limit) }, signal),
      this.service.json(motionPath, { ...params, scale: String(this.config.history.motionBucketSeconds) }, signal),
    ]);
    if (!Array.isArray(events) || !Array.isArray(motion)) throw new CameraError(503, "Invalid camera history response");
    const timeline = new Timeline(id, end, this.now(), this.config.history);
    const items = [
      ...events.flatMap((item) => timeline.object(item)),
      ...motion.flatMap((item) => timeline.motion(item)),
    ];
    items.sort((a, b) => b.start - a.start);
    const visible = items.slice(0, this.config.history.limit);
    return {
      state: HistoryState.Ready,
      items: visible,
      before: visible.length ? (visible.at(-1)?.start ?? start) - 0.001 : start,
    };
  }
}
