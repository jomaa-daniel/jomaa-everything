import { HistoryState } from "./video/protocol.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CameraError, CameraSources, type CameraConfig, type MonitoringConfig } from "./video/config.js";
import { RecordingService, eventMedia, snapshot } from "./video/recordings.js";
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
    return camera.configured ? HistoryState.Ready : HistoryState.Unconfigured;
  }
  async history(id: string, before: string | null, signal: AbortSignal) {
    const state = this.#state(id);
    return state === HistoryState.Ready
      ? this.#history.history(id, before, signal)
      : { state, items: [], before: null };
  }
  #require(id: string) {
    if (this.#state(id) !== HistoryState.Ready) throw new CameraError(503, "Camera monitoring is not configured");
  }
  async eventMedia(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    eventID: string,
    file: string,
    signal: AbortSignal,
  ) {
    this.#require(id);
    const media = eventMedia(file);
    const event = await this.#provider.event(id, eventID, signal);
    if (media === snapshot) {
      this.#require(id);
      if (event["has_snapshot"] !== true) throw new CameraError(404, "Snapshot not available");
      return this.#provider.eventSnapshot(req, res, eventID, signal);
    }
    const range = eventWindow(event, this.now(), this.config.history.maxClipSeconds);
    if (!range?.available) throw new CameraError(404, "Recording not available");
    return this.#clip(req, res, id, range.start, range.stop, signal);
  }
  #clip(req: IncomingMessage, res: ServerResponse, id: string, from: number, to: number, signal: AbortSignal) {
    this.#require(id);
    if (!number(from) || !number(to) || to > this.now() || to <= from || to - from > this.config.history.maxClipSeconds)
      throw new CameraError(400, "Invalid recording range");
    return this.#provider.recording(req, res, id, from, to, signal);
  }

  async recording(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    start: string,
    end: string,
    signal: AbortSignal,
  ) {
    return this.#clip(req, res, id, start ? Number(start) : NaN, end ? Number(end) : NaN, signal);
  }
  async snapshot(req: IncomingMessage, res: ServerResponse, id: string, start: string, signal: AbortSignal) {
    this.#require(id);
    const time = Number(start);
    if (!start || !number(time) || time > this.now()) throw new CameraError(400, "Invalid recording time");
    return this.#provider.snapshot(req, res, id, time, signal);
  }
}
