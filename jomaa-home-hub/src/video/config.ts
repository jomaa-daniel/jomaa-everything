import { Rejection } from "../rejection.js";
import { Fields, isObject, parseJson } from "../json.js";
import { flag, positive, section, text } from "../startup/schema.js";

export type CameraConfig = ReturnType<typeof parseCameraConfig>;
export class CameraError extends Rejection {}
export const cameraPath = "/api/cameras";

const playbackSettings = section({
  refreshSeconds: positive,
  requestTimeoutSeconds: positive,
  autoplay: flag,
  muted: flag,
});
const readCamera = section({
  id: text,
  name: text,
  sourceEnv: text,
  monitoring: section({
    enabled: flag,
    config(raw: unknown) {
      if (!isObject(raw)) throw new Error("invalid camera monitoring settings");
      return raw;
    },
  }),
});
function camera(raw: unknown) {
  const entry = readCamera(raw, "camera");
  if (!/^[a-z][a-z0-9_-]*$/.test(entry.id) || !entry.name.trim() || !/^[A-Z][A-Z0-9_]*$/.test(entry.sourceEnv))
    throw new Error("invalid camera id, name or sourceEnv");
  return entry;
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
export function parseCameraConfig(raw: string) {
  const root = new Fields(parseJson(raw), "camera config").required("server", "playback", "cameras");
  const server = new Fields(root.value("server"), "server");
  const hlsAddress = text(server.value("hlsAddress"), "server.hlsAddress");
  if (!httpOrigin(new URL("http://" + hlsAddress)))
    throw new Error("server.hlsAddress must be a host and port without credentials or a path");
  const list = root.value("cameras");
  if (!Array.isArray(list)) throw new Error("cameras must be a list");
  const cameras = list.map(camera);
  const ids = new Set(cameras.map((item) => item.id));
  const sources = new Set(cameras.map((item) => item.sourceEnv));
  if (ids.size !== cameras.length || sources.size !== cameras.length)
    throw new Error("camera identifiers and source environment keys must be unique");
  return { server: { hlsAddress }, playback: playbackSettings(root.value("playback"), "playback"), cameras };
}

export type MonitoringConfig = ReturnType<typeof parseMonitoringConfig>;
const historySettings = section({
  lookbackHours: positive,
  limit: positive,
  motionBucketSeconds: positive,
  maxClipSeconds: positive,
  maxMediaBytes: positive,
  requestTimeoutSeconds: positive,
});
const api = section({ origin: text }, true);
const ports = section({ api }, true);
const container = section({ ports }, true);
export function parseMonitoringConfig(raw: string) {
  const root = new Fields(parseJson(raw), "monitoring config").required("enabled", "container", "history");
  const { origin } = container(root.value("container"), "container").ports.api;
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
  #describe({ id, name, monitoring, sourceEnv }: CameraConfig["cameras"][number]) {
    return { id, configured: !!this.environment[sourceEnv], name, monitored: monitoring.enabled };
  }
  lookup(id: string) {
    const found = this.config.cameras.find((source) => source.id === id);
    if (!found) throw new CameraError(404, "Camera not found");
    return this.#describe(found);
  }
  inventory() {
    return this.config.cameras.map((camera) => this.#describe(camera));
  }
}
