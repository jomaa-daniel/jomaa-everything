import type { IncomingMessage, ServerResponse } from "node:http";
import { isObject, parseJson } from "../json.js";
import { catalog } from "../nodes.js";
import { CameraError, type MonitoringConfig } from "./config.js";
import { withTimeout } from "../http/message.js";
import { transfer } from "../bounded-response.js";
import { deliver } from "./transfer.js";

export const eventID = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const eventPath = "/api/events";
const motionPath = "/api/review/activity/motion";
export const clip = { file: "clip.mp4", contentType: "video/mp4" } as const;
export const snapshot = { file: "snapshot.jpg", contentType: "image/jpeg" } as const;
type Media = typeof clip | typeof snapshot;
const isRows = (value: unknown): value is unknown[] => Array.isArray(value);

export function eventMedia(file: string) {
  const media = [clip, snapshot].find((item) => item.file === file);
  if (!media) throw new CameraError(400, "Invalid activity media");
  return media;
}

export class RecordingService {
  constructor(
    private readonly config: MonitoringConfig,
    private readonly transport: typeof fetch,
  ) {}
  async activity(id: string, start: number, end: number, signal: AbortSignal) {
    const params = { cameras: id, after: String(start), before: String(end) };
    const { limit, motionBucketSeconds } = this.config.history;
    const read = async (path: string, extra: Record<string, string>): Promise<unknown[]> => {
      const query = new URLSearchParams({ ...params, ...extra });
      const rows = await this.#json(path + "?" + query.toString(), signal);
      if (!isRows(rows)) throw new CameraError(503, "Invalid camera history response");
      return rows;
    };
    const [events, motion] = await Promise.all([
      read(eventPath, { limit: String(limit) }),
      read(motionPath, { scale: String(motionBucketSeconds) }),
    ]);
    return { events, motion };
  }
  async event(id: string, event: string, signal: AbortSignal) {
    if (!eventID.test(event)) throw new CameraError(400, "Invalid activity id");
    const record = await this.#json(eventPath + "/" + encodeURIComponent(event), signal);
    if (!isObject(record) || record["id"] !== event || record["camera"] !== id)
      throw new CameraError(404, "Activity not found");
    return record;
  }

  async #json(path: string, signal: AbortSignal) {
    const deadline = withTimeout(signal, this.config.history.requestTimeoutSeconds * 1000);
    const unavailable = "Camera history is unavailable";
    try {
      const response = await this.transport(new URL(path, this.config.origin), {
        redirect: "manual",
        signal: deadline,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) throw new CameraError(404, "Activity not found");
        throw new CameraError(503, unavailable);
      }
      const chunks: Uint8Array[] = [];
      await transfer(
        response,
        catalog.transport.maxResponseBytes,
        () => new CameraError(502, "Camera history exceeds the response limit"),
        (chunk) => {
          chunks.push(chunk);
        },
      );
      return parseJson(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (error instanceof CameraError) throw error;
      throw new CameraError(deadline.aborted ? 504 : 503, unavailable);
    }
  }
  eventSnapshot(req: IncomingMessage, res: ServerResponse, event: string, signal: AbortSignal) {
    return this.#send(req, res, `${eventPath}/${encodeURIComponent(event)}`, snapshot, signal);
  }
  recording(req: IncomingMessage, res: ServerResponse, id: string, from: number, to: number, signal: AbortSignal) {
    return this.#send(req, res, `/api/${encodeURIComponent(id)}/start/${from}/end/${to}`, clip, signal);
  }
  snapshot(req: IncomingMessage, res: ServerResponse, id: string, time: number, signal: AbortSignal) {
    return this.#send(req, res, `/api/${encodeURIComponent(id)}/recordings/${time}`, snapshot, signal);
  }
  #send(req: IncomingMessage, res: ServerResponse, path: string, media: Media, signal: AbortSignal) {
    return deliver(
      this.transport,
      new URL(path + "/" + media.file, this.config.origin),
      {
        limit: this.config.history.maxMediaBytes,
        timeoutSeconds: this.config.history.requestTimeoutSeconds,
        unavailable: "Camera media is unavailable",
        tooLarge: "Recording exceeds the response limit",
        contentType: media.contentType,
      },
      req,
      res,
      signal,
    );
  }
}
