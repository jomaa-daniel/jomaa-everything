import { isObject } from "../json.js";
import { cameraPath, CameraError, type MonitoringConfig } from "./config.js";
import { type RecordingService, clip, snapshot, eventID } from "./recordings.js";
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

export class ActivityHistory {
  constructor(
    private readonly config: MonitoringConfig,
    private readonly service: Pick<RecordingService, "activity">,
    private readonly now: () => number,
  ) {}

  async history(camera: string, before: string | null, signal: AbortSignal) {
    const { lookbackHours, motionBucketSeconds, maxClipSeconds, limit } = this.config.history;
    const until = before === null ? this.now() : Number(before);
    if (!number(until) || until > this.now()) throw new CameraError(400, "Invalid history time");
    const after = Math.max(0, until - lookbackHours * 3600);
    const { events, motion } = await this.service.activity(camera, after, until, signal);
    const now = this.now();
    const base = cameraPath + "/" + encodeURIComponent(camera);
    const rows = (records: readonly unknown[]) =>
      records.filter(isObject).filter((record) => record["camera"] === camera);

    const objects = rows(events).flatMap((record) => {
      const id = record["id"],
        label = record["label"];
      if (typeof id !== "string" || !eventID.test(id) || typeof label !== "string") return [];
      const range = eventWindow(record, now, maxClipSeconds);
      if (!range || range.start > until) return [];
      const url = base + "/events/" + encodeURIComponent(id) + "/";
      return [
        {
          id,
          label,
          camera,
          kind: ActivityType.Object,
          start: range.start,
          end: range.finish,
          clipSeconds: range.stop - range.start,
          clip: range.available ? url + clip.file : null,
          snapshot: record["has_snapshot"] === true ? url + snapshot.file : null,
        },
      ];
    });
    const buckets = rows(motion).flatMap((record) => {
      const start = record["start_time"],
        strength = record["motion"];
      if (!number(start) || start > until || start >= now || !number(strength) || strength === 0) return [];
      const end = Math.min(start + motionBucketSeconds, now);
      const url = `${base}/recordings/${start}/`;
      return [
        {
          id: `motion-${start}`,
          label: "Motion",
          camera,
          kind: ActivityType.Motion,
          start,
          end,
          clipSeconds: end - start,
          clip: `${url}${end}/${clip.file}`,
          snapshot: url + snapshot.file,
        },
      ];
    });
    const items = [...objects, ...buckets].sort((a, b) => b.start - a.start).slice(0, limit);
    const last = items.at(-1);
    return { state: HistoryState.Ready, items, before: last ? last.start - 0.001 : after };
  }
}
