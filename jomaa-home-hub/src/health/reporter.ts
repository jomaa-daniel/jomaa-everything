import { Rejection } from "../rejection.js";
import { isIP } from "node:net";
import { isObject, parseJson } from "../json.js";
export class HealthError extends Rejection {}

const ReporterHealth = { Healthy: "healthy", Degraded: "degraded" } as const;

export type Heartbeat = ReturnType<typeof heartbeat>;

export const ReporterState = {
  Pending: "pending",
  Online: "online",
  Degraded: ReporterHealth.Degraded,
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
  const extra = Object.keys(body).find((field) => !keys.includes(field));
  if (extra !== undefined) throw new HealthError(400, `unknown field: ${extra}`);
}

function isPrintable(character: string) {
  const code = character.charCodeAt(0);
  return code >= 32 && code !== 127;
}
export function text(value: unknown, name: string, min: number, max: number): string {
  if (typeof value === "string" && value.length >= min && value.length <= max && Array.from(value).every(isPrintable))
    return value;
  throw new HealthError(400, `${name} must be text of ${min}–${max} characters without control characters`);
}

export function integer(value: unknown, name: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max) return value;
  throw new HealthError(400, `${name} must be a whole number from ${min} to ${max}`);
}

export const bootPattern = /^[a-f0-9]{16,64}$/;
function ipAddress(input: unknown) {
  const address = text(input, "ip", 3, 45);
  if (!isIP(address)) throw new HealthError(400, "ip must be an IP address");
  return address;
}
export function heartbeat(body: Record<string, unknown>) {
  const bootId = text(body["bootId"], "bootId", 16, 64);
  if (!bootPattern.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  const status = body["status"];
  if (status !== ReporterHealth.Healthy && status !== ReporterHealth.Degraded)
    throw new HealthError(400, "status must be healthy or degraded");
  const { rssi, message, ip } = body;
  const ping = {
    status,
    bootId,
    sequence: integer(body["sequence"], "sequence"),
    firmware: text(body["firmware"], "firmware", 1, 80),
    uptimeSeconds: integer(body["uptimeSeconds"], "uptimeSeconds"),
    freeHeapBytes: integer(body["freeHeapBytes"], "freeHeapBytes"),
    ...(rssi === undefined ? {} : { rssi: integer(rssi, "rssi", -127, 0) }),
    ...(message === undefined ? {} : { message: text(message, "message", 1, 240) }),
    ...(ip === undefined ? {} : { ip: ipAddress(ip) }),
  } as const;
  allowed(body, Object.keys(ping));
  return ping;
}
