import type { RequestContext } from "./router.js";
import { reportBody } from "./message.js";
import { clientIP, isHTTPS, LoginLimiter } from "../limiter.js";
import { settings } from "../settings.js";
import type { Log } from "../log.js";
import { HealthError, type HealthStore } from "../health/store.js";

export function localStore(store: HealthStore | null) {
  if (!store) throw new HealthError(404, "not found");
  return store;
}

type Upload = Pick<RequestContext, "req" | "res" | "signal">;

type ReportRoute = {
  path: string;
  limit?: number;
  commit: (
    store: HealthStore,
    id: string,
    data: Readonly<Record<string, unknown>>,
    res: Upload["res"],
    log: Log,
  ) => object;
};
export const heartbeatRoute: ReportRoute = {
  path: "/health",
  commit(store, id, data, response, log) {
    const result = store.record(id, data);
    if (result.registered) {
      response.statusCode = 201;
      log.info("health device registered", { deviceId: id });
    }
    return { ok: true, ...result };
  },
};
export const reportRoutes: ReportRoute[] = [
  heartbeatRoute,
  {
    path: "/configuration/report",
    commit: (store, id, data) => ({ ok: true, ...store.configurations.report(id, data) }),
  },
  { path: "/fan/report", commit: (store, id, data) => store.fan.record(id, data) },
  {
    path: "/i2c",
    limit: settings.i2c.maxRequestBytes,
    commit(store, id, data) {
      const { duplicate } = store.i2c.record(id, data);
      return { ok: true, duplicate };
    },
  },
];
/** Verify credentials before accepting bytes and again immediately before committing the report. */
export class ReportReceiver {
  readonly #limiter = new LoginLimiter();
  constructor(
    private readonly store: HealthStore | null,
    private readonly log: Log,
  ) {}
  async receive(route: ReportRoute, id: string, { req, res, signal }: Upload) {
    if (!isHTTPS(req)) throw new HealthError(426, "device health reports require HTTPS");
    const client = clientIP(req);
    if (!this.#limiter.allow(client).ok) throw new HealthError(429, "too many invalid device credentials");
    const store = localStore(this.store);
    const authorization = req.headers.authorization;
    const prefix = "Bearer ";
    const token = authorization?.startsWith(prefix) ? authorization.slice(prefix.length) : "";
    try {
      store.authenticate(id, token);
    } catch (error) {
      this.#limiter.fail(client);
      throw error;
    }
    const data = await reportBody(req, route.limit);
    signal.throwIfAborted();
    store.authenticate(id, token);
    return route.commit(store, id, data, res, this.log);
  }
}
