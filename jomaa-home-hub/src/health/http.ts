import { Capability, Entry, type RequestContext, type Router } from "../http/router.js";
import { reportBody } from "../http/message.js";
import { domain } from "../domain-settings.js";
import { clientIP, isHTTPS, LoginLimiter } from "../limiter.js";
import { settings } from "../settings.js";
import type { Log } from "../log.js";
import type { DeviceCatalog } from "../layout/catalog.js";
import { wiringCatalog } from "../pico-wiring.js";
import { simulate } from "./pico-simulator.js";
import { HealthError, type HealthStore } from "./store.js";
import { openCapture } from "./live.js";

const devices = "/api/devices";
const member = devices + "/{id}";
function secure({ req }: RequestContext) {
  const addr = req.socket.remoteAddress;
  if (!isHTTPS(req) && addr !== "::1" && addr !== "127.0.0.1" && addr !== "::ffff:127.0.0.1")
    throw new HealthError(426, "credential issuance requires HTTPS or local access");
}

type Upload = Pick<RequestContext, "req" | "res" | "signal">;

function reportRoute(
  path: string,
  commit: (
    store: HealthStore,
    id: string,
    body: Readonly<Record<string, unknown>>,
    res: Upload["res"],
    log: Log,
  ) => object,
  limit?: number,
) {
  return { path, commit, limit };
}

export const heartbeatRoute = reportRoute("/health", (store, id, body, res, log) => {
  const status = store.record(id, body);
  if (status.registered) {
    res.statusCode = 201;
    log.info("health device registered", { deviceId: id });
  }
  return { ok: true, ...status };
});
export const reportRoutes = [
  heartbeatRoute,
  reportRoute("/configuration/report", (store, id, data) => ({ ok: true, ...store.configurations.report(id, data) })),
  reportRoute("/fan/report", (store, id, data) => store.fan.record(id, data)),
  reportRoute(
    "/i2c",
    (store, id, data) => ({ ok: true, duplicate: store.i2c.record(id, data).duplicate }),
    settings.i2c.maxRequestBytes,
  ),
];

/** Verify credentials before accepting bytes and again immediately before committing the report. */
export class ReportReceiver {
  readonly #limiter = new LoginLimiter();
  constructor(
    private readonly store: HealthStore | null,
    private readonly log: Log,
  ) {}
  async receive(route: ReturnType<typeof reportRoute>, id: string, { req, res, signal }: Upload) {
    if (!isHTTPS(req)) throw new HealthError(426, "device health reports require HTTPS");
    const client = clientIP(req);
    if (!this.#limiter.allow(client).ok) throw new HealthError(429, "too many invalid device credentials");
    const authorization = req.headers.authorization;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    const store = this.store;
    if (!store) throw new HealthError(404, "not found");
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

export class HealthHttp {
  readonly #receiver: ReportReceiver;
  constructor(
    private readonly local: HealthStore | null,
    private readonly catalog: DeviceCatalog,
    private readonly log: Log,
  ) {
    this.#receiver = new ReportReceiver(local, log);
  }

  get #store() {
    if (!this.local) throw new HealthError(404, "not found");
    return this.local;
  }

  register(router: Router) {
    const reports = router.json(Entry.Reporter, member);
    for (const route of reportRoutes)
      reports.post(route.path, (context) => this.#receiver.receive(route, context.params[0] ?? "", context));

    const collection = router.json(Capability.Devices, devices);
    const device = router.json(Capability.Devices, member);
    collection.get("", () => this.catalog.diagnostics(this.#store));
    collection.get("/picos", () => ({ ...wiringCatalog(), devices: this.#store.picos() }));
    collection.post("/picos/simulate", async ({ req }) => {
      if (!this.local) throw new HealthError(404, "not found");
      return simulate(await reportBody(req));
    });
    collection.post(
      "/enroll",
      async (ctx) => {
        secure(ctx);
        return this.#store.enroll(await reportBody(ctx.req));
      },
      201,
    );
    device.get("", ({ params: [id = ""] }) => ({ device: this.#store.get(id) }));
    device.patch("", async ({ req, params: [id = ""] }) => ({ device: this.#store.update(id, await reportBody(req)) }));
    device.get("/logs", ({ url, params: [id = ""] }) => this.#store.logs(id, ...page(url, domain.health.logLimit)));
    device.post("/revoke", ({ params: [id = ""] }) => {
      const device = this.#store.revoke(id);
      this.log.info("health device revoked", { deviceId: id });
      return { device };
    });
    device.post("/credential", (ctx) => {
      secure(ctx);
      return this.#store.rotate(ctx.params[0] ?? "");
    });
    device.get("/i2c", ({ url, params: [id = ""] }) => {
      const [limit, before] = page(url, settings.i2c.historyLimit);
      if (limit > settings.i2c.historyLimit) throw new HealthError(400, "limit too large");
      return this.#store.i2c.logs(id, limit, before);
    });
    router.stream(member + "/i2c/events", Capability.Devices, (ctx) => {
      openCapture(this.#store.i2c, ctx.params[0] ?? "", ctx);
    });
    device.post("/debug", ({ params: [id = ""] }) => this.#store.debug.view(id));
    device.get("/configuration", ({ params: [id = ""] }) => ({ configuration: this.#store.configurations.get(id) }));
    device.put(
      "/configuration",
      async ({ req, params: [id = ""] }) => ({
        configuration: this.#store.configurations.write(id, await reportBody(req), req.headers["if-match"]),
      }),
      202,
    );
    device.get("/fan", ({ params: [id = ""] }) => ({ fan: this.#store.fan.get(id) }));
    device.put(
      "/fan",
      async ({ req, params: [id = ""] }) => ({ fan: this.#store.fan.write(id, await reportBody(req)) }),
      202,
    );
  }
}

function page({ searchParams }: URL, defaultLimit: number) {
  const before = searchParams.get("before");
  return [Number(searchParams.get("limit") ?? defaultLimit), before === null ? undefined : Number(before)] as const;
}
