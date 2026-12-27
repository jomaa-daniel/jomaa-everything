import { isObject } from "../json.js";
import { CameraError, type MonitoringConfig } from "./config.js";
import { RecordingService, eventPath, motionPath, eventID } from "./recordings.js";
interface Activity {
  kind: "object" | "motion";
  id: string;
  camera: string;
  label: string;
  start: number;
  end: number | null;
  snapshot: string | null;
  clip: string | null;
  clipSeconds: number;
}

export function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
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
    const items: Activity[] = [];
    for (const raw of events) {
      if (!isObject(raw)) continue;
      const event = raw;
      if (
        event["camera"] !== id ||
        typeof event["id"] !== "string" ||
        !eventID.test(event["id"]) ||
        typeof event["label"] !== "string" ||
        !number(event["start_time"]) ||
        event["start_time"] > end ||
        !(event["end_time"] === null || number(event["end_time"]))
      )
        continue;
      const base = `/api/cameras/${encodeURIComponent(id)}/events/${encodeURIComponent(event["id"])}`;
      const clipSeconds = Math.min(
        this.config.history.maxClipSeconds,
        (event["end_time"] ?? this.now()) - event["start_time"],
      );
      items.push({
        kind: "object",
        id: event["id"],
        camera: id,
        label: event["label"],
        start: event["start_time"],
        end: event["end_time"],
        snapshot: event["has_snapshot"] === true ? `${base}/snapshot.jpg` : null,
        clip: event["has_clip"] === true && clipSeconds > 0 ? `${base}/clip.mp4` : null,
        clipSeconds,
      });
    }
    for (const raw of motion) {
      if (!isObject(raw)) continue;
      const item = raw;
      if (item["camera"] !== id || !number(item["start_time"]) || !number(item["motion"]) || item["motion"] <= 0)
        continue;
      if (item["start_time"] > end) continue;
      const motionEnd = Math.min(this.now(), item["start_time"] + this.config.history.motionBucketSeconds);
      if (motionEnd <= item["start_time"]) continue;
      const base = `/api/cameras/${encodeURIComponent(id)}/recordings/${item["start_time"]}`;
      items.push({
        kind: "motion",
        id: `motion-${item["start_time"]}`,
        camera: id,
        label: "Motion",
        start: item["start_time"],
        end: motionEnd,
        snapshot: `${base}/snapshot.jpg`,
        clip: `${base}/${motionEnd}/clip.mp4`,
        clipSeconds: motionEnd - item["start_time"],
      });
    }
    items.sort((a, b) => b.start - a.start);
    const visible = items.slice(0, this.config.history.limit);
    return {
      state: "ready",
      items: visible,
      before: visible.length ? (visible.at(-1)?.start ?? start) - 0.001 : start,
    };
  }
}
