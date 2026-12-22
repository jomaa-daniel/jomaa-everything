// Request plumbing shared by the API and its feature modules.
import type { IncomingMessage, ServerResponse } from "node:http";
import { requestBody } from "./request-body.js";
import { Fields, parseJson } from "./json.js";
import type { Principal } from "./principal.js";
import type { AuthorizationService, Requirement } from "./authorization.js";

const maxBodyBytes = 64 << 10;

/** A request the API refuses with a status and message. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: string[];
  /** Aborted when the client goes away. */
  signal: AbortSignal;
  principal: Principal | null;
}

export type Handler = (ctx: RequestContext) => Promise<void>;

export interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
  requires: Requirement;
  responseLimit?: number | undefined;
}

/** A feature's routes; the API checks each route's requirement before running it. */
export interface FeatureModule {
  routes(): Route[];
}

/** A route whose {name} path segments become params. */
export function route(
  method: string,
  path: string,
  requires: Requirement,
  handler: Handler,
  responseLimit?: number,
): Route {
  return {
    method,
    pattern: new RegExp(
      "^" +
        path
          .split(/(\{\w+\})/)
          .map((part) => (/^\{\w+\}$/.test(part) ? "([^/]+)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
          .join("") +
        "$",
    ),
    handler,
    requires,
    responseLimit,
  };
}
/** A request on its way to a route: the caller is resolved and the path is parsed. */
export interface RouteRequest {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  signal: AbortSignal;
  principal: Principal | null;
}

/**
 * Runs the route matching the request's method and path once the principal
 * meets its requirement; false when no route's path matches. A path served
 * under another method is a 405 when strict.
 */
export async function serveRoutes(
  routes: Route[],
  authorization: AuthorizationService,
  { req, res, path, signal, principal }: RouteRequest,
  strict: boolean,
): Promise<boolean> {
  let pathMatched = false;
  for (const r of routes) {
    const m = r.pattern.exec(path);
    if (!m) {
      continue;
    }
    pathMatched = true;
    if (r.method === req.method) {
      authorization.require(principal, r.requires);
      await r.handler({ req, res, params: m.slice(1).map(decodeParam), signal, principal });
      return true;
    }
  }
  if (strict && pathMatched) {
    throw new HttpError(405, "method not allowed");
  }
  return false;
}

/** Refuses browser requests from another site; scripts with an Authorization header send no Origin. */
export function requireSameOrigin(req: IncomingMessage): void {
  if (req.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "cross-site request refused");
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw new HttpError(403, "cross-site request refused");
  }
  if (host !== req.headers.host) throw new HttpError(403, "cross-site request refused");
}

/** Decodes one path segment; a malformed escape like %E0%A4 is the client's mistake. */
export function decodeParam(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    throw new HttpError(400, "malformed path");
  }
}

/** The request's signal, also aborted after ms. */
export function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

/** Reads a JSON object body of at most 64 KiB. */
export async function readBody(req: IncomingMessage): Promise<Fields> {
  return new Fields(parseJson((await requestBody(req, maxBodyBytes)).toString("utf8")), "body");
}

export function writeJSON(res: ServerResponse, status: number, v: unknown): void {
  if (res.headersSent) {
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(v) + "\n");
}

export function writeError(res: ServerResponse, status: number, msg: string): void {
  writeJSON(res, status, { error: msg });
}
