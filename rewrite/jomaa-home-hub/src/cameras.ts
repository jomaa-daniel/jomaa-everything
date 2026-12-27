import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { releaseRoot, settings } from "./settings.js";
import { CameraMonitoring, parseMonitoringConfig } from "./camera-monitoring.js";
import { catalog } from "./nodes.js";
import { CameraError, CameraSources, parseCameraConfig, type CameraConfig } from "./video/config.js";
import { deliver } from "./video/transfer.js";
export { CameraError, parseCameraConfig, type CameraConfig };
const mediaFile = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(m3u8|mp4|m4s|ts|aac)$/;
const masterPlaylist = "index.m3u8";
const readerCheck = "cookieCheck";
const readerSession = "session";
const hlsParameters = new Set(["_HLS_msn", "_HLS_part", "_HLS_skip", readerCheck, readerSession]);
/** Authenticated metadata and HLS media from the local MediaMTX service. */
export class Cameras {
  readonly #sources: CameraSources;
  constructor(
    readonly config: CameraConfig,
    environment: NodeJS.ProcessEnv = process.env,
    private readonly transport: typeof fetch = fetch,
    readonly monitoring: CameraMonitoring | null = null,
  ) {
    this.#sources = new CameraSources(config, environment);
  }

  static load(): Cameras {
    const config = parseCameraConfig(readFileSync(new URL(settings.cameraConfigFile, releaseRoot), "utf8"));
    const monitoring = new CameraMonitoring(
      parseMonitoringConfig(readFileSync(new URL(settings.cameraMonitoringConfigFile, releaseRoot), "utf8")),
      config,
    );
    return new Cameras(config, process.env, fetch, monitoring);
  }

  inventory() {
    return {
      playback: this.config.playback,
      monitoring: this.monitoring?.inventory() ?? null,
      cameras: this.#sources.inventory().map(({ id, name, configured }) => ({
        id,
        name,
        configured,
        stream: `/api/cameras/${encodeURIComponent(id)}/hls/${masterPlaylist}`,
      })),
    };
  }
  async media(req: IncomingMessage, res: ServerResponse, id: string, file: string, signal: AbortSignal) {
    const camera = this.#sources.lookup(id);
    if (!camera.configured) throw new CameraError(503, "Camera source is not configured");
    if (!mediaFile.test(file) || file.includes("..")) throw new CameraError(400, "Invalid media file");
    const requested = new URL(req.url ?? "/", "http://hub");
    const url = new URL(
      `/${encodeURIComponent(id)}/${encodeURIComponent(file)}`,
      `http://${this.config.server.hlsAddress}`,
    );
    for (const [key, value] of requested.searchParams) if (hlsParameters.has(key)) url.searchParams.append(key, value);
    if (file === masterPlaylist) url.searchParams.set(readerCheck, "1");

    await deliver(
      this.transport,
      url,
      {
        limit: catalog.transport.maxResponseBytes,
        timeoutSeconds: this.config.playback.requestTimeoutSeconds,
        unavailable: "Camera stream is unavailable",
        tooLarge: "Camera media exceeds the response limit",
      },
      req,
      res,
      signal,
    );
  }
}
