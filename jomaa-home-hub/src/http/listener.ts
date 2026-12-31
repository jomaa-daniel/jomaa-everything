import type { IncomingMessage, ServerResponse } from "node:http";
import { InvalidCommandError } from "../device.js";
import { NotFoundError } from "../hub.js";
import { HealthError } from "../health/store.js";
import { JsonShapeError } from "../json.js";
import { BodyLimitError } from "../request-body.js";
import { Rejection } from "../rejection.js";
import { deploySettings } from "../settings.js";
import { runtime } from "../runtime-settings.js";
import type { Dispatch } from "../access/policy.js";
import type { Log } from "../log.js";
import { VisitorScheme, visitorScheme } from "./proxy.js";
import { HttpError, writeJSON } from "./message.js";

function rejection(cause: unknown, log: Log) {
  if (cause instanceof Rejection) return cause;
  if (cause instanceof BodyLimitError) return new HttpError(413, cause.message);
  if (cause instanceof NotFoundError) return new HttpError(404, cause.message);
  if (cause instanceof JsonShapeError) return new HttpError(400, "bad request body: " + cause.message);
  if (cause instanceof InvalidCommandError) return new HttpError(400, cause.message);
  log.error("request failed", { type: cause instanceof Error ? cause.name : typeof cause });
  return new HttpError(500, "internal error");
}
function redirect(req: IncomingMessage, res: ServerResponse) {
  const { host } = req.headers;
  if (!host || !/^[a-zA-Z0-9.-]+(?::\d+)?$/.test(host) || (req.method !== "GET" && req.method !== "HEAD")) {
    writeJSON(res, 403, { error: "use HTTPS" });
    return;
  }
  res.writeHead(308, { "Cache-Control": "no-store", Location: "https://" + host + (req.url ?? "/") }).end();
}

export function listener(dispatch: Pick<Dispatch, "handle">, log: Log) {
  return (req: IncomingMessage, res: ServerResponse) => {
    switch (visitorScheme(req)) {
      case VisitorScheme.Plain:
        redirect(req, res);
        return;
      case VisitorScheme.Secure:
        res.setHeader("Strict-Transport-Security", "max-age=" + String(deploySettings.hstsMaxAgeSeconds));
        break;
    }
    const connection = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) connection.abort();
    });
    void dispatch.handle(req, res, connection.signal).catch((cause: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const result = rejection(cause, log);
      if (result instanceof HealthError && result.status === 429)
        res.setHeader("Retry-After", runtime.reportRetrySeconds);
      writeJSON(res, result.status, result.response());
    });
  };
}
