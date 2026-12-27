import type { IncomingMessage, ServerResponse } from "node:http";
import { CameraError, CameraSources, type CameraConfig, type MonitoringConfig } from "./video/config.js";
import { RecordingService, eventPath } from "./video/recordings.js";
import { ActivityHistory, number } from "./video/history.js";
export { parseMonitoringConfig, type MonitoringConfig } from "./video/config.js";

export class CameraMonitoring {
  now = () => Date.now() / 1000;
  readonly #sources: CameraSources;
  readonly #provider: RecordingService;
  readonly #history: ActivityHistory;
  constructor(
    readonly config: MonitoringConfig,
    cameras: CameraConfig,
    environment: NodeJS.ProcessEnv = process.env,
    transport: typeof fetch = fetch,
  ) {
    this.#sources = new CameraSources(cameras, environment);
    this.#provider = new RecordingService(config, transport);
    this.#history = new ActivityHistory(config, this.#provider, () => this.now());
  }
  inventory() {
    return {
      enabled: this.config.enabled,
      lookbackHours: this.config.history.lookbackHours,
      maxClipSeconds: this.config.history.maxClipSeconds,
    };
  }

  #state(id: string) {
    const camera = this.#sources.lookup(id);
    if (!this.config.enabled || !camera.monitored) return "disabled";
    return camera.configured ? null : "unconfigured";
  }
  async history(id: string, before: string | null, signal: AbortSignal) {
    const state = this.#state(id);
    return state ? { state, items: [], before: null } : this.#history.history(id, before, signal);
  }
  #range(start: string, end: string) {
    const from = Number(start),
      to = Number(end);
    if (
      !start ||
      !end ||
      !number(from) ||
      !number(to) ||
      to <= from ||
      to > this.now() ||
      to - from > this.config.history.maxClipSeconds
    )
      throw new CameraError(400, "Invalid recording range");
    return { from, to };
  }

  async eventMedia(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    eventID: string,
    file: string,
    signal: AbortSignal,
  ) {
    if (this.#state(id)) throw new CameraError(503, "Camera monitoring is not configured");
    if (file !== "snapshot.jpg" && file !== "clip.mp4") throw new CameraError(400, "Invalid activity media");
    const event = await this.#provider.event(id, eventID, signal);
    if (file === "snapshot.jpg") {
      if (event["has_snapshot"] !== true) throw new CameraError(404, "Snapshot not available");
      await this.#provider.send(req, res, `${eventPath}/${encodeURIComponent(eventID)}/${file}`, file, signal);
    } else {
      if (
        event["has_clip"] !== true ||
        !number(event["start_time"]) ||
        event["start_time"] > this.now() ||
        !(event["end_time"] === null || number(event["end_time"]))
      )
        throw new CameraError(404, "Recording not available");
      const end = Math.min(event["end_time"] ?? this.now(), event["start_time"] + this.config.history.maxClipSeconds);
      await this.recording(req, res, id, String(event["start_time"]), String(end), signal);
    }
  }

  async recording(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    start: string,
    end: string,
    signal: AbortSignal,
  ) {
    if (this.#state(id)) throw new CameraError(503, "Camera monitoring is not configured");
    const { from, to } = this.#range(start, end);
    await this.#provider.send(
      req,
      res,
      `/api/${encodeURIComponent(id)}/start/${from}/end/${to}/clip.mp4`,
      "clip.mp4",
      signal,
    );
  }

  async snapshot(req: IncomingMessage, res: ServerResponse, id: string, start: string, signal: AbortSignal) {
    if (this.#state(id)) throw new CameraError(503, "Camera monitoring is not configured");
    const time = Number(start);
    if (!start || !number(time) || time > this.now()) throw new CameraError(400, "Invalid recording time");
    await this.#provider.send(
      req,
      res,
      `/api/${encodeURIComponent(id)}/recordings/${time}/snapshot.jpg`,
      "snapshot.jpg",
      signal,
    );
  }
}
