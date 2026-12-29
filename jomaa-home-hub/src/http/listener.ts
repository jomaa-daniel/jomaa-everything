import { Rejection } from "../rejection.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { InvalidCommandError } from "../device.js";
import { NotFoundError } from "../hub.js";
import type { Dispatch } from "../access/policy.js";
import { HealthError } from "../health/store.js";
import { JsonShapeError } from "../json.js";
import { VisitorScheme, visitorScheme } from "../limiter.js";
import type { Log } from "../log.js";
import { BodyLimitError } from "../request-body.js";
import { runtime } from "../runtime-settings.js";
import { deploySettings } from "../settings.js";
import { HttpError, writeJSON } from "./message.js";

function refuse(req: IncomingMessage, res: ServerResponse) {
  const host = req.headers.host ?? "";
  if ((req.method === "HEAD" || req.method === "GET") && /^[a-z0-9.-]+(:\d+)?$/i.test(host)) {
    res.writeHead(308, { Location: `https://${host}${req.url ?? "/"}`, "Cache-Control": "no-store" });
    res.end();
  } else writeJSON(res, 403, { error: "use HTTPS" });
}

function failure(error: unknown, log: Log): Rejection {
  if (error instanceof Rejection) return error;
  if (error instanceof InvalidCommandError) return new HttpError(400, error.message);
  if (error instanceof NotFoundError) return new HttpError(404, error.message);
  if (error instanceof BodyLimitError) return new HttpError(413, error.message);
  if (error instanceof JsonShapeError) return new HttpError(400, `bad request body: ${error.message}`);
  log.error("request failed", { type: error instanceof Error ? error.name : typeof error });
  return new HttpError(500, "internal error");
}

export function listener(dispatch: Dispatch, log: Log) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const scheme = visitorScheme(req);
    if (scheme === VisitorScheme.Plain) {
      refuse(req, res);
      return;
    }
    if (scheme === VisitorScheme.Secure)
      res.setHeader("Strict-Transport-Security", `max-age=${deploySettings.hstsMaxAgeSeconds}`);
    const lifetime = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) lifetime.abort();
    });
    void dispatch.handle(req, res, lifetime.signal).catch((error: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const result = failure(error, log);
      if (result instanceof HealthError && result.status === 429)
        res.setHeader("Retry-After", String(runtime.reportRetrySeconds));
      writeJSON(res, result.status, result.response());
    });
  };
}
