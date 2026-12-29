import type { IncomingMessage, ServerResponse } from "node:http";
import { isObject, parseJson } from "../json.js";
import { catalog } from "../nodes.js";
import { CameraError, type MonitoringConfig } from "./config.js";
import { transfer } from "../bounded-response.js";
import { deliver } from "./transfer.js";

export const eventID = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const eventPath = "/api/events";
const motionPath = "/api/review/activity/motion";
export const clip = { file: "clip.mp4", contentType: "video/mp4" } as const;
export const snapshot = { file: "snapshot.jpg", contentType: "image/jpeg" } as const;
type Media = typeof clip | typeof snapshot;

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
  #url(path: string, params: Record<string, string> = {}) {
    const url = new URL(path, this.config.origin);
    url.search = new URLSearchParams(params).toString();
    return url;
  }

  async activity(id: string, start: number, end: number, signal: AbortSignal) {
    const params = { cameras: id, after: String(start), before: String(end) };
    const { limit, motionBucketSeconds } = this.config.history;
    const [events, motion] = await Promise.all([
      this.#json(eventPath, { ...params, limit: String(limit) }, signal),
      this.#json(motionPath, { ...params, scale: String(motionBucketSeconds) }, signal),
    ]);
    if (!Array.isArray(events) || !Array.isArray(motion)) throw new CameraError(503, "Invalid camera history response");
    return { events, motion };
  }

  async #json(path: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.config.history.requestTimeoutSeconds * 1000)]);
    try {
      const response = await this.transport(this.#url(path, params), { redirect: "manual", signal: deadline });
      if (!response.ok) {
        await response.body?.cancel();
        throw new CameraError(
          response.status === 404 ? 404 : 503,
          response.status === 404 ? "Activity not found" : "Camera history is unavailable",
        );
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
      throw new CameraError(deadline.aborted ? 504 : 503, "Camera history is unavailable");
    }
  }

  async event(id: string, event: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (!eventID.test(event)) throw new CameraError(400, "Invalid activity id");
    const value = await this.#json(`${eventPath}/${encodeURIComponent(event)}`, {}, signal);

    if (!isObject(value) || value["camera"] !== id || value["id"] !== event)
      throw new CameraError(404, "Activity not found");
    return value;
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
  async #send(req: IncomingMessage, res: ServerResponse, path: string, media: Media, signal: AbortSignal) {
    await deliver(
      this.transport,
      this.#url(path + "/" + media.file),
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
