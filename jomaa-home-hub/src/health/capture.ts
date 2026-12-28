import { deflateRawSync, inflateRawSync } from "node:zlib";
import { settings } from "../settings.js";
import { HealthError, allowed, bootPattern } from "./reporter.js";

export interface Capture {
  bootId: string;
  sequence: number;
  bus: number;
  startUs: number;
  endUs: number;
  data: string;
  dropped: number;
}

export interface CaptureLog extends Capture {
  id: number;
  receivedAt: number;
  firstSequence: number;
  captures: number;
  condensed: string;
}

export function integer(value: unknown, name: string, min = 0): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= min) return value;
  throw new HealthError(400, `${name} must be a whole number of at least ${min}`);
}

export function capture(body: Record<string, unknown>): Capture {
  const { data, bootId, sequence, bus, startUs, endUs, dropped, ...extras } = body;
  allowed(extras, []);
  if (typeof bootId !== "string" || !bootPattern.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  if (
    typeof data !== "string" ||
    data.length % 2 ||
    data.length / 2 > settings.i2c.maxDataBytes ||
    /[^a-f0-9]/.test(data)
  )
    throw new HealthError(400, "data must be bounded, lowercase hexadecimal bytes");
  const channel = integer(bus, "bus");
  if (channel > 1) throw new HealthError(400, "bus must be 0 or 1");
  const start = integer(startUs, "startUs");
  const end = integer(endUs, "endUs");
  if (start >= end) throw new HealthError(400, "endUs must exceed startUs");
  return {
    data,
    bootId,
    sequence: integer(sequence, "sequence"),
    startUs: start,
    endUs: end,
    bus: channel,
    dropped: integer(dropped, "dropped"),
  };
}

/** The tag belongs to the stored format and is consumed only at the persistence boundary. */
enum Encoding {
  Idle = "empty",
  Zeros = "zero",
  Raw = "hex",
  Deflated = "deflate",
}
const tagged = (format: Encoding, payload: string | number) => `${format}:${payload}`;
export function condense(data: string, captures: number) {
  if (data.length === 0) return tagged(Encoding.Idle, captures);
  const bytes = Buffer.from(data, "hex");
  const choices = [tagged(Encoding.Raw, data), tagged(Encoding.Deflated, deflateRawSync(bytes).toString("base64"))];
  if (bytes.every((byte) => byte === 0)) choices.push(tagged(Encoding.Zeros, bytes.length));
  return choices.reduce((a, b) => (a.length <= b.length ? a : b));
}
export function expand(value: string): string {
  const colon = value.indexOf(":");
  const payload = value.slice(colon + 1);
  const tag: unknown = colon > 0 ? value.slice(0, colon) : null;
  const encoding = Object.values(Encoding).find((format) => format === tag);
  switch (encoding) {
    case Encoding.Idle:
      return "";
    case Encoding.Raw:
      return payload;
    case Encoding.Deflated: {
      const input = Buffer.from(payload, "base64");
      return inflateRawSync(input, { maxOutputLength: settings.i2c.maxDataBytes }).toString("hex");
    }
    case Encoding.Zeros: {
      const count = Number(payload);
      if (Number.isSafeInteger(count) && count >= 0 && count <= settings.i2c.maxDataBytes) return "00".repeat(count);
    }
  }
  throw new Error("invalid stored capture encoding");
}
