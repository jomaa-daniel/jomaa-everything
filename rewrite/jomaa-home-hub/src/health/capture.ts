import { deflateRawSync, inflateRawSync } from "node:zlib";
import { settings } from "../settings.js";
import { HealthError } from "./reporter.js";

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
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min)
    throw new HealthError(400, `${name} must be a whole number of at least ${min}`);
  return value;
}

export function capture(body: Record<string, unknown>): Capture {
  const keys = ["bootId", "sequence", "bus", "startUs", "endUs", "data", "dropped"];
  for (const key of Object.keys(body)) if (!keys.includes(key)) throw new HealthError(400, `unknown field: ${key}`);
  if (typeof body["bootId"] !== "string" || !/^[a-f0-9]{16,64}$/.test(body["bootId"]))
    throw new HealthError(400, "bootId must be hexadecimal");
  const data = body["data"];
  if (typeof data !== "string" || !/^(?:[a-f0-9]{2})*$/.test(data) || data.length > settings.i2c.maxDataBytes * 2)
    throw new HealthError(400, "data must be bounded, lowercase hexadecimal bytes");
  const bus = integer(body["bus"], "bus");
  if (bus > 1) throw new HealthError(400, "bus must be 0 or 1");
  const startUs = integer(body["startUs"], "startUs");
  const endUs = integer(body["endUs"], "endUs");
  if (endUs <= startUs) throw new HealthError(400, "endUs must exceed startUs");
  return {
    bootId: body["bootId"],
    sequence: integer(body["sequence"], "sequence"),
    bus,
    startUs,
    endUs,
    data,
    dropped: integer(body["dropped"], "dropped"),
  };
}

/** Lossless string encodings retain zero bytes and condense captures with no bus activity. */
export function condense(data: string, captures: number): string {
  if (!data) return `empty:${captures}`;
  const literal = "hex:" + data;
  const compressed = "deflate:" + deflateRawSync(Buffer.from(data, "hex")).toString("base64");
  const zero = /^0+$/.test(data) ? `zero:${data.length / 2}` : literal;
  return [literal, compressed, zero].reduce((shortest, value) => (value.length < shortest.length ? value : shortest));
}

export function expand(value: string): string {
  const [encoding, data] = value.split(":", 2);
  if (encoding === "empty") return "";
  if (encoding === "zero") return "00".repeat(Number(data));
  if (encoding === "hex") return data ?? "";
  if (encoding === "deflate")
    return inflateRawSync(Buffer.from(data ?? "", "base64"), { maxOutputLength: settings.i2c.maxDataBytes }).toString(
      "hex",
    );
  throw new Error("invalid stored capture encoding");
}
