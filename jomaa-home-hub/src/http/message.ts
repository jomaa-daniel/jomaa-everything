import type { IncomingMessage, ServerResponse } from "node:http";
import { Fields, parseJson, isObject, JsonShapeError } from "../json.js";
import { requestBody } from "../request-body.js";
import { Rejection } from "../rejection.js";
import { runtime } from "../runtime-settings.js";
export const eventStream = { contentType: "text/event-stream", denied: "event: denied\ndata: {}\n\n" } as const;
export class HttpError extends Rejection {}

export function writeJSON(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed || res.headersSent) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(value) + "\n");
}
async function decode(req: IncomingMessage, max: number) {
  const input = await requestBody(req, max);
  return parseJson(input.toString("utf8"));
}
export async function readBody(req: IncomingMessage) {
  return new Fields(await decode(req, runtime.bodyBytes), "body");
}
export function jsonBody(req: IncomingMessage, limit: number) {
  const mime = req.headers["content-type"]?.split(";", 1)[0]?.trim();
  if (mime !== "application/json") throw new HttpError(415, "use application/json");
  return decode(req, limit);
}
export async function reportBody(req: IncomingMessage, max = runtime.reportBytes) {
  try {
    const payload = await jsonBody(req, max);
    if (isObject(payload)) return payload;
    throw new HttpError(400, "body must be a JSON object");
  } catch (error) {
    if (error instanceof JsonShapeError) throw new HttpError(400, "invalid JSON");
    throw error;
  }
}
export const withTimeout = (signal: AbortSignal, ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
export function requireSameOrigin({ headers }: IncomingMessage) {
  const origin = headers.origin;
  const permitted = origin === undefined || (URL.canParse(origin) && new URL(origin).host === headers.host);
  if (!permitted || headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "cross-site request refused");
}
export function requireService<T>(service: T | null | undefined, message: string) {
  if (service == null) throw new HttpError(503, message);
  return service;
}
