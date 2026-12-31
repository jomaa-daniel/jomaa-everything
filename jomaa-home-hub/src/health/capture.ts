import { deflateRawSync, inflateRawSync } from "node:zlib";
import { settings } from "../settings.js";
import { HealthError, allowed, bootPattern, integer } from "./reporter.js";

export type Capture = ReturnType<typeof capture>;

export interface CaptureLog extends Capture {
  id: number;
  receivedAt: number;
  firstSequence: number;
  captures: number;
  condensed: string;
}

export function capture(body: Record<string, unknown>) {
  const { data, bootId, sequence, bus, startUs, endUs, dropped, ...extras } = body;
  allowed(extras, []);
  if (typeof bootId !== "string" || !bootPattern.test(bootId)) throw new HealthError(400, "bootId must be hexadecimal");
  const limit = settings.i2c.maxDataBytes * 2;
  if (typeof data !== "string" || data.length > limit || data.length % 2 !== 0 || /[^a-f0-9]/.test(data))
    throw new HealthError(400, "data must be bounded, lowercase hexadecimal bytes");
  const channel = integer(bus, "bus");
  if (channel > 1) throw new HealthError(400, "bus must be 0 or 1");
  const bounds = { startUs: integer(startUs, "startUs"), endUs: integer(endUs, "endUs") };
  if (bounds.endUs <= bounds.startUs) throw new HealthError(400, "endUs must exceed startUs");
  return {
    ...bounds,
    bus: channel,
    bootId,
    data,
    sequence: integer(sequence, "sequence"),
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
  const raw = tagged(Encoding.Raw, data);
  const deflated = tagged(Encoding.Deflated, deflateRawSync(bytes).toString("base64"));
  const shorter = raw.length <= deflated.length ? raw : deflated;
  if (bytes.some((byte) => byte !== 0)) return shorter;
  const zeros = tagged(Encoding.Zeros, bytes.length);
  return zeros.length < shorter.length ? zeros : shorter;
}
export function expand(value: string): string {
  const encoding = Object.values(Encoding).find((key) => value.startsWith(key + ":"));
  if (!encoding) throw new Error("invalid stored capture encoding");
  const payload = value.slice(encoding.length + 1);
  const { maxDataBytes } = settings.i2c;
  switch (encoding) {
    case Encoding.Idle:
      return "";
    case Encoding.Raw:
      return payload;
    case Encoding.Deflated:
      return inflateRawSync(Buffer.from(payload, "base64"), { maxOutputLength: maxDataBytes }).toString("hex");
    case Encoding.Zeros: {
      const count = Number(payload);
      if (!Number.isSafeInteger(count) || count < 0 || count > maxDataBytes)
        throw new Error("invalid stored capture encoding");
      return "00".repeat(count);
    }
  }
}
