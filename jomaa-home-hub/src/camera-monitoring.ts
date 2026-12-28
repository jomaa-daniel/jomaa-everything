import { HistoryState } from "./video/protocol.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CameraError, CameraSources, type CameraConfig, type MonitoringConfig } from "./video/config.js";
import { RecordingService, eventPath } from "./video/recordings.js";
import { ActivityHistory, eventWindow, number } from "./video/history.js";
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
    const {
      enabled,
      history: { lookbackHours, maxClipSeconds },
    } = this.config;
    return { enabled, lookbackHours, maxClipSeconds };
  }

  #state(id: string) {
    const camera = this.#sources.lookup(id);
    if (!this.config.enabled || !camera.monitored) return HistoryState.Disabled;
    return camera.configured ? null : HistoryState.Unconfigured;
  }
  async history(id: string, before: string | null, signal: AbortSignal) {
    const state = this.#state(id);
    return state ? { state, items: [], before: null } : this.#history.history(id, before, signal);
  }
  #time(input: string, problem: string) {
    const parsed = Number(input);
    if (input && number(parsed) && parsed <= this.now()) return parsed;
    throw new CameraError(400, problem);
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
      return;
    }
    const range = eventWindow(event, this.now(), this.config.history.maxClipSeconds);
    if (!range?.available) throw new CameraError(404, "Recording not available");
    await this.recording(req, res, id, String(range.start), String(range.stop), signal);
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
    const problem = "Invalid recording range";
    const from = this.#time(start, problem),
      to = this.#time(end, problem);
    if (to <= from || to - from > this.config.history.maxClipSeconds) throw new CameraError(400, problem);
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
    const time = this.#time(start, "Invalid recording time");
    await this.#provider.send(
      req,
      res,
      `/api/${encodeURIComponent(id)}/recordings/${time}/snapshot.jpg`,
      "snapshot.jpg",
      signal,
    );
  }
}
