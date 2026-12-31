import { ReporterState, revoked } from "./reporter-state.js";
export { ReporterState, online, revoked } from "./reporter-state.js";
import { Rejection } from "../rejection.js";
import { isIP } from "node:net";
import { isObject, parseJson } from "../json.js";
export class HealthError extends Rejection {}

export enum ReporterHealth {
  Healthy = "healthy",
  Degraded = "degraded",
}

export type Heartbeat = Omit<ReturnType<typeof heartbeat>, "status"> & { status: `${ReporterHealth}` };

export interface ManagedDevice {
  id: string;
  name: string;
  intervalSeconds: number;
  status: `${ReporterState}`;
  enrolledAt: number;
  registeredAt: number | null;
  lastSeen: number | null;
  latest: Heartbeat | null;
}

export function requireReporter(device: ManagedDevice) {
  if (revoked(device)) throw new HealthError(401, "invalid device credential");
  return device;
}
export function storedHeartbeat(payload: string): Heartbeat {
  const decoded = parseJson(payload);
  if (isObject(decoded)) return heartbeat(decoded);
  throw new Error("invalid stored heartbeat");
}
export function allowed(body: Record<string, unknown>, keys: string[]) {
  for (const key of Object.keys(body)) if (!keys.includes(key)) throw new HealthError(400, "unknown field: " + key);
}

export function text(value: unknown, name: string, min: number, max: number): string {
  const invalid = () =>
    new HealthError(400, `${name} must be text of ${min}–${max} characters without control characters`);
  if (typeof value !== "string" || value.length < min || value.length > max) throw invalid();
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) throw invalid();
  }
  return value;
}

export function integer(value: unknown, name: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || !(min <= value && value <= max))
    throw new HealthError(400, `${name} must be a whole number from ${min} to ${max}`);
  return value;
}

export const bootPattern = /^[a-f0-9]{16,64}$/;
function ipAddress(input: unknown) {
  const address = text(input, "ip", 3, 45);
  if (!isIP(address)) throw new HealthError(400, "ip must be an IP address");
  return address;
}
export function heartbeat(body: Record<string, unknown>) {
  const { bootId: rawBootId, status, sequence, firmware, uptimeSeconds, freeHeapBytes, rssi, message, ip } = body;
  const bootId = text(rawBootId, "bootId", 16, 64);
  if (!bootPattern.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  if (status !== ReporterHealth.Healthy && status !== ReporterHealth.Degraded)
    throw new HealthError(400, "status must be healthy or degraded");
  const ping = {
    status,
    bootId,
    sequence: integer(sequence, "sequence"),
    firmware: text(firmware, "firmware", 1, 80),
    uptimeSeconds: integer(uptimeSeconds, "uptimeSeconds"),
    freeHeapBytes: integer(freeHeapBytes, "freeHeapBytes"),
    ...(rssi === undefined ? {} : { rssi: integer(rssi, "rssi", -127, 0) }),
    ...(message === undefined ? {} : { message: text(message, "message", 1, 240) }),
    ...(ip === undefined ? {} : { ip: ipAddress(ip) }),
  } as const;
  allowed(body, Object.keys(ping));
  return ping;
}
