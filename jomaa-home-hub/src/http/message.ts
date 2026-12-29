import { Rejection } from "../rejection.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Fields, isObject, JsonShapeError, parseJson } from "../json.js";
import { requestBody } from "../request-body.js";
import { runtime } from "../runtime-settings.js";

export const eventStream = {
  contentType: "text/event-stream",
  denied: "event: denied\ndata: {}\n\n",
} as const;

export class HttpError extends Rejection {}
export function writeJSON(res: ServerResponse, status: number, value: unknown) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value) + "\n");
}
export async function readBody(req: IncomingMessage) {
  return new Fields(parseJson((await requestBody(req, runtime.bodyBytes)).toString("utf8")), "body");
}
export async function jsonBody(req: IncomingMessage, limit: number) {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
    throw new HttpError(415, "use application/json");
  const content = await requestBody(req, limit);
  return parseJson(content.toString("utf8"));
}
export async function reportBody(req: IncomingMessage, limit = runtime.reportBytes) {
  let value: unknown;
  try {
    value = await jsonBody(req, limit);
  } catch (error) {
    if (error instanceof JsonShapeError) throw new HttpError(400, "invalid JSON");
    throw error;
  }
  if (!isObject(value)) throw new HttpError(400, "body must be a JSON object");
  return value;
}
export function withTimeout(signal: AbortSignal, ms: number) {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}
export function requireSameOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  const denied = () => new HttpError(403, "cross-site request refused");
  if (req.headers["sec-fetch-site"] === "cross-site") throw denied();
  if (origin === undefined) return;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw denied();
  }
  if (host !== req.headers.host) throw denied();
}

/** Check availability only for local requests. The gateway can forward without a local service. */
export function requireService<T>(service: T | null | undefined, message: string) {
  if (service == null) throw new HttpError(503, message);
  return service;
}
