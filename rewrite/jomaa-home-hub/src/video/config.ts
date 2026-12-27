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

export function parseCameraConfig(text: string): CameraConfig {
  const root = new Fields(parseJson(text), "camera config").required("server", "playback", "cameras");
  const server = new Fields(root.value("server"), "server");
  const hlsAddress = server.required("hlsAddress").string("hlsAddress") ?? "";
  const origin = new URL(`http://${hlsAddress}`);
  if (
    !origin.hostname ||
    !origin.port ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("server.hlsAddress must be a host and port without credentials or a path");
  const playback = new Fields(root.value("playback"), "playback")
    .only("refreshSeconds", "requestTimeoutSeconds", "autoplay", "muted")
    .required("refreshSeconds", "requestTimeoutSeconds", "autoplay", "muted");
  const refreshSeconds = playback.int("refreshSeconds");
  const requestTimeoutSeconds = playback.int("requestTimeoutSeconds");
  const autoplay = playback.bool("autoplay");
  const muted = playback.bool("muted");
  if (
    refreshSeconds === null ||
    refreshSeconds <= 0 ||
    requestTimeoutSeconds === null ||
    requestTimeoutSeconds <= 0 ||
    autoplay === null ||
    muted === null
  )
    throw new Error("invalid camera playback settings");
  if (!Array.isArray(root.value("cameras"))) throw new Error("cameras must be a list");
  const cameras = root.list("cameras").map((value) => {
    const camera = new Fields(value, "camera")
      .only("id", "name", "sourceEnv", "monitoring")
      .required("id", "name", "sourceEnv", "monitoring");
    const id = camera.string("id") ?? "";
    const name = camera.string("name") ?? "";
    const sourceEnv = camera.string("sourceEnv") ?? "";
    if (!/^[a-z][a-z0-9_-]*$/.test(id) || !name.trim() || !/^[A-Z][A-Z0-9_]*$/.test(sourceEnv))
      throw new Error("invalid camera id, name or sourceEnv");
    const monitoring = new Fields(camera.value("monitoring"), "camera.monitoring")
      .only("enabled", "config")
      .required("enabled", "config");
    const enabled = monitoring.bool("enabled");
    const overrides = monitoring.value("config");
    if (enabled === null || !isObject(overrides)) throw new Error("invalid camera monitoring settings");
    return { id, name, sourceEnv, monitoring: { enabled, config: overrides } };
  });
  if (
    new Set(cameras.map((camera) => camera.id)).size !== cameras.length ||
    new Set(cameras.map((camera) => camera.sourceEnv)).size !== cameras.length
  )
    throw new Error("camera identifiers and source environment keys must be unique");
  return { server: { hlsAddress }, playback: { refreshSeconds, requestTimeoutSeconds, autoplay, muted }, cameras };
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
const historyKeys = [
  "lookbackHours",
  "limit",
  "motionBucketSeconds",
  "maxClipSeconds",
  "maxMediaBytes",
  "requestTimeoutSeconds",
] as const;
export function parseMonitoringConfig(text: string): MonitoringConfig {
  const root = new Fields(parseJson(text), "monitoring config").required("enabled", "container", "history");
  const enabled = root.bool("enabled");
  const ports = new Fields(new Fields(root.value("container"), "container").value("ports"), "ports");
  const origin = new Fields(ports.value("api"), "api port").string("origin") ?? "";
  const url = new URL(origin);
  if (
    enabled === null ||
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("invalid private monitoring origin or enabled setting");
  const fields = new Fields(root.value("history"), "history").only(...historyKeys).required(...historyKeys);
  const history = Object.fromEntries(
    historyKeys.map((key) => {
      const value = fields.int(key);
      if (value === null || value <= 0) throw new Error(`history.${key} must be positive`);
      return [key, value];
    }),
  ) as MonitoringConfig["history"];
  if (history.motionBucketSeconds > history.maxClipSeconds || history.motionBucketSeconds > 3600)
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
