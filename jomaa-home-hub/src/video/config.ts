import { Fields, isObject, parseJson } from "../json.js";
export interface CameraConfig {
  server: { hlsAddress: string };
  playback: { refreshSeconds: number; requestTimeoutSeconds: number; autoplay: boolean; muted: boolean };
  cameras: {
    id: string;
    name: string;
    sourceEnv: string;
    monitoring: { enabled: boolean; config: Record<string, unknown> };
  }[];
}

export class CameraError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

import { flag, positive, section, text as name } from "../startup/schema.js";

const playbackSettings = section<CameraConfig["playback"]>({
  refreshSeconds: positive,
  requestTimeoutSeconds: positive,
  autoplay: flag,
  muted: flag,
});
function camera(raw: unknown): CameraConfig["cameras"][number] {
  const f = new Fields(raw, "camera").exact("id", "name", "sourceEnv", "monitoring");
  const id = f.string("id") ?? "",
    label = f.string("name") ?? "",
    sourceEnv = f.string("sourceEnv") ?? "";
  if (!/^[a-z][a-z0-9_-]*$/.test(id) || !label.trim() || !/^[A-Z][A-Z0-9_]*$/.test(sourceEnv))
    throw new Error("invalid camera id, name or sourceEnv");
  const meta = new Fields(f.value("monitoring"), "camera.monitoring").exact("enabled", "config");
  const config = meta.value("config"),
    enabled = meta.bool("enabled");
  if (!isObject(config) || enabled === null) throw new Error("invalid camera monitoring settings");
  return { id, name: label, sourceEnv, monitoring: { enabled, config } };
}
function httpOrigin(url: URL) {
  return (
    url.protocol === "http:" &&
    Boolean(url.hostname && url.port) &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
  );
}
export function parseCameraConfig(raw: string): CameraConfig {
  const root = new Fields(parseJson(raw), "camera config").required("server", "playback", "cameras");
  const server = new Fields(root.value("server"), "server");
  const hlsAddress = name(server.value("hlsAddress"), "server.hlsAddress");
  if (!httpOrigin(new URL("http://" + hlsAddress)))
    throw new Error("server.hlsAddress must be a host and port without credentials or a path");
  const list = root.value("cameras");
  if (!Array.isArray(list)) throw new Error("cameras must be a list");
  const cameras = list.map(camera);
  for (const property of ["id", "sourceEnv"] as const) {
    if (new Set(cameras.map((entry) => entry[property])).size !== cameras.length)
      throw new Error("camera identifiers and source environment keys must be unique");
  }
  return { server: { hlsAddress }, playback: playbackSettings(root.value("playback"), "playback"), cameras };
}

export interface MonitoringConfig {
  enabled: boolean;
  origin: string;
  history: {
    lookbackHours: number;
    limit: number;
    motionBucketSeconds: number;
    maxClipSeconds: number;
    maxMediaBytes: number;
    requestTimeoutSeconds: number;
  };
}
const historySettings = section<MonitoringConfig["history"]>({
  lookbackHours: positive,
  limit: positive,
  motionBucketSeconds: positive,
  maxClipSeconds: positive,
  maxMediaBytes: positive,
  requestTimeoutSeconds: positive,
});
export function parseMonitoringConfig(text: string): MonitoringConfig {
  const root = new Fields(parseJson(text), "monitoring config").required("enabled", "container", "history");
  const container = new Fields(root.value("container"), "container");
  const ports = new Fields(container.value("ports"), "ports");
  const origin = name(new Fields(ports.value("api"), "api port").value("origin"), "api.origin");
  const endpoint = new URL(origin);
  const enabled = root.bool("enabled");
  if (enabled === null || !httpOrigin(endpoint) || endpoint.hostname !== "127.0.0.1")
    throw new Error("invalid private monitoring origin or enabled setting");
  const history = historySettings(root.value("history"), "history");
  if (history.motionBucketSeconds > Math.min(3600, history.maxClipSeconds))
    throw new Error("motion buckets must fit a clip and an hour");
  return { enabled, origin, history };
}

export class CameraSources {
  constructor(
    private readonly config: CameraConfig,
    private readonly environment: NodeJS.ProcessEnv,
  ) {}
  lookup(id: string) {
    const camera = this.config.cameras.find((camera) => camera.id === id);
    if (!camera) throw new CameraError(404, "Camera not found");
    return {
      id,
      configured: Boolean(this.environment[camera.sourceEnv]),
      name: camera.name,
      monitored: camera.monitoring.enabled,
    };
  }
  inventory() {
    return this.config.cameras.map(({ id }) => this.lookup(id));
  }
}
