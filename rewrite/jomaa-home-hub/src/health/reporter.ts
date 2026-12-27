import { isIP } from "node:net";
import { isObject, parseJson } from "../json.js";
export class HealthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Heartbeat {
  bootId: string;
  sequence: number;
  firmware: string;
  uptimeSeconds: number;
  freeHeapBytes: number;
  rssi?: number;
  ip?: string;
  status: "healthy" | "degraded";
  message?: string;
}

export const ReporterState = {
  Pending: "pending",
  Online: "online",
  Degraded: "degraded",
  Offline: "offline",
  Revoked: "revoked",
} as const;

export interface ManagedDevice {
  id: string;
  name: string;
  intervalSeconds: number;
  status: (typeof ReporterState)[keyof typeof ReporterState];
  enrolledAt: number;
  registeredAt: number | null;
  lastSeen: number | null;
  latest: Heartbeat | null;
}

export function online(device: Pick<ManagedDevice, "status">) {
  return device.status === ReporterState.Online || device.status === ReporterState.Degraded;
}
export function storedHeartbeat(payload: string): Heartbeat {
  const value = parseJson(payload);
  if (!isObject(value)) throw new Error("invalid stored heartbeat");
  return heartbeat(value);
}
export function allowed(body: Record<string, unknown>, keys: string[]): void {
  for (const key of Object.keys(body)) if (!keys.includes(key)) throw new HealthError(400, `unknown field: ${key}`);
}

export function text(value: unknown, name: string, min: number, max: number): string {
  if (
    typeof value !== "string" ||
    value.length < min ||
    value.length > max ||
    Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new HealthError(400, `${name} must be text of ${min}–${max} characters without control characters`);
  }
  return value;
}

export function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new HealthError(400, `${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function heartbeat(body: Record<string, unknown>): Heartbeat {
  allowed(body, [
    "bootId",
    "sequence",
    "firmware",
    "uptimeSeconds",
    "freeHeapBytes",
    "rssi",
    "ip",
    "status",
    "message",
  ]);
  const bootId = text(body["bootId"], "bootId", 16, 64);
  if (!/^[a-f0-9]+$/.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  if (body["status"] !== "healthy" && body["status"] !== "degraded")
    throw new HealthError(400, "status must be healthy or degraded");
  const ping: Heartbeat = {
    bootId,
    sequence: integer(body["sequence"], "sequence", 0, Number.MAX_SAFE_INTEGER),
    firmware: text(body["firmware"], "firmware", 1, 80),
    uptimeSeconds: integer(body["uptimeSeconds"], "uptimeSeconds", 0, Number.MAX_SAFE_INTEGER),
    freeHeapBytes: integer(body["freeHeapBytes"], "freeHeapBytes", 0, Number.MAX_SAFE_INTEGER),
    status: body["status"],
  };
  if (body["rssi"] !== undefined) ping.rssi = integer(body["rssi"], "rssi", -127, 0);
  if (body["ip"] !== undefined) {
    ping.ip = text(body["ip"], "ip", 3, 45);
    if (!isIP(ping.ip)) throw new HealthError(400, "ip must be an IP address");
  }
  if (body["message"] !== undefined) ping.message = text(body["message"], "message", 1, 240);
  return ping;
}
