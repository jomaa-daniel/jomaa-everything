import { Capability, Entry, type RequestContext, type Router } from "../http/router.js";
import { reportBody } from "../http/message.js";
import { domain } from "../domain-settings.js";
import { clientIP, isHTTPS, LoginLimiter } from "../limiter.js";
import { settings } from "../settings.js";
import type { Log } from "../log.js";
import type { DeviceCatalog } from "../layout/catalog.js";
import { wiringCatalog } from "../pico-wiring.js";
import { PicoDebug } from "./pico-debug.js";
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

export class HealthHttp {
  readonly #limiter = new LoginLimiter();
  readonly #capture: PicoDebug | null;
  constructor(
    private readonly local: HealthStore | null,
    private readonly catalog: DeviceCatalog,
    private readonly log: Log,
  ) {
    this.#capture = local ? new PicoDebug(local) : null;
  }

  get #store() {
    if (!this.local) throw new HealthError(404, "not found");
    return this.local;
  }
  get #debug() {
    if (!this.#capture) throw new HealthError(404, "not found");
    return this.#capture;
  }

  register(router: Router) {
    const reports = router.json(Entry.Reporter, member);
    const receive =
      (
        commit: (id: string, body: Readonly<Record<string, unknown>>, context: RequestContext) => object,
        limit?: number,
      ) =>
      async (context: RequestContext) => {
        const { id, token } = this.#authenticate(context);
        const data = await reportBody(context.req, limit);
        context.signal.throwIfAborted();
        this.#store.authenticate(id, token);
        return commit(id, data, context);
      };
    reports.post(
      "/health",
      receive((id, body, { res }) => {
        const status = this.#store.record(id, body);
        if (status.registered) {
          res.statusCode = 201;
          this.log.info("health device registered", { deviceId: id });
        }
        return { ok: true, ...status };
      }),
    );
    reports.post(
      "/configuration/report",
      receive((id, { debug, ...report }) => {
        const command = this.#store.configurations.report(id, report);
        const capture = this.#debug.report(id, debug, String(report["installId"]), command.revision);
        return { ok: true, ...command, debug: capture };
      }),
    );
    reports.post(
      "/fan/report",
      receive((id, data) => this.#store.fan.record(id, data)),
    );
    reports.post(
      "/i2c",
      receive(
        (id, data) => ({ ok: true, duplicate: this.#store.i2c.record(id, data).duplicate }),
        settings.i2c.maxRequestBytes,
      ),
    );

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
    device.post("/debug", ({ params: [id = ""] }) => this.#debug.view(id));
    device.get("/configuration", ({ params: [id = ""] }) => ({ configuration: this.#store.configurations.get(id) }));
    device.put(
      "/configuration",
      async ({ req, params: [id = ""] }) => ({
        configuration: this.#store.configurations.write(id, await reportBody(req)),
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

  #authenticate({ req, params: [id = ""] }: RequestContext) {
    if (!isHTTPS(req)) throw new HealthError(426, "device health reports require HTTPS");
    const client = clientIP(req);
    if (!this.#limiter.allow(client).ok) throw new HealthError(429, "too many invalid device credentials");
    const authorization = req.headers.authorization;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    try {
      this.#store.authenticate(id, token);
      return { id, token };
    } catch (error) {
      this.#limiter.fail(client);
      throw error;
    }
  }
}

function page({ searchParams }: URL, defaultLimit: number) {
  const before = searchParams.get("before");
  return [Number(searchParams.get("limit") ?? defaultLimit), before === null ? undefined : Number(before)] as const;
}
