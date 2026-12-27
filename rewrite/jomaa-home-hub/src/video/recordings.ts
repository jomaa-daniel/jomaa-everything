import type { IncomingMessage, ServerResponse } from "node:http";
import { isObject, parseJson } from "../json.js";
import { catalog } from "../nodes.js";
import { CameraError, type MonitoringConfig } from "./config.js";
import { transfer } from "../bounded-response.js";
import { deliver } from "./transfer.js";

export const eventID = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
export const eventPath = "/api/events";
export const motionPath = "/api/review/activity/motion";
const mediaTypes = { "snapshot.jpg": "image/jpeg", "clip.mp4": "video/mp4" } as const;
export type MediaFile = keyof typeof mediaTypes;

export class RecordingService {
  constructor(
    private readonly config: MonitoringConfig,
    private readonly transport: typeof fetch,
  ) {}
  #url(path: string, params: Record<string, string> = {}) {
    const url = new URL(path, this.config.origin);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  async json(path: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> {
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
    const value = await this.json(`${eventPath}/${encodeURIComponent(event)}`, {}, signal);

    if (!isObject(value) || value["camera"] !== id) throw new CameraError(404, "Activity not found");
    return value;
  }
  async send(req: IncomingMessage, res: ServerResponse, path: string, file: MediaFile, signal: AbortSignal) {
    await deliver(
      this.transport,
      this.#url(path),
      {
        limit: this.config.history.maxMediaBytes,
        timeoutSeconds: this.config.history.requestTimeoutSeconds,
        unavailable: "Camera media is unavailable",
        tooLarge: "Recording exceeds the response limit",
        contentType: mediaTypes[file],
      },
      req,
      res,
      signal,
    );
  }
}
