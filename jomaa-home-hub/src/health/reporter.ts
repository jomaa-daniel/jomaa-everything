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

const ReporterHealth = { Healthy: "healthy", Degraded: "degraded" } as const;

export interface Heartbeat {
  bootId: string;
  sequence: number;
  firmware: string;
  uptimeSeconds: number;
  freeHeapBytes: number;
  rssi?: number;
  ip?: string;
  status: (typeof ReporterHealth)[keyof typeof ReporterHealth];
  message?: string;
}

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
export function heartbeat(body: Record<string, unknown>): Heartbeat {
  const {
    bootId: reportedBoot,
    sequence,
    firmware,
    uptimeSeconds,
    freeHeapBytes,
    status,
    rssi,
    message,
    ip,
    ...extra
  } = body;
  allowed(extra, []);
  const bootId = text(reportedBoot, "bootId", 16, 64);
  if (!bootPattern.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  if (status !== ReporterHealth.Healthy && status !== ReporterHealth.Degraded)
    throw new HealthError(400, "status must be healthy or degraded");
  const ping: Heartbeat = {
    status,
    bootId,
    sequence: integer(sequence, "sequence"),
    firmware: text(firmware, "firmware", 1, 80),
    uptimeSeconds: integer(uptimeSeconds, "uptimeSeconds"),
    freeHeapBytes: integer(freeHeapBytes, "freeHeapBytes"),
  };
  if (rssi !== undefined) ping.rssi = integer(rssi, "rssi", -127, 0);
  if (ip !== undefined) {
    const address = text(ip, "ip", 3, 45);
    if (isIP(address) === 0) throw new HealthError(400, "ip must be an IP address");
    ping.ip = address;
  }
  if (message !== undefined) ping.message = text(message, "message", 1, 240);
  return ping;
}
