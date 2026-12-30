import { localStore, ReportReceiver, reportRoutes } from "../http/reports.js";
import { Capability, Entry, type RequestContext, type Router } from "../http/router.js";
import { reportBody } from "../http/message.js";
import { domain } from "../domain-settings.js";
import { isHTTPS } from "../limiter.js";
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
    return localStore(this.local);
  }

  register(router: Router) {
    const reports = router.json(Entry.Reporter, member);
    for (const route of reportRoutes)
      reports.post(route.path, (context) => this.#receiver.receive(route, context.params[0] ?? "", context));

    this.#collection(router);
    this.#device(router);
  }
  #collection(router: Router) {
    const collection = router.json(Capability.Devices, devices);
    collection.get("", () => this.catalog.diagnostics(this.#store));
    collection.get("/picos", () => ({ ...wiringCatalog(), devices: this.#store.picos() }));
    collection.post("/picos/simulate", async ({ req }) => {
      localStore(this.local);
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
  }
  #device(router: Router) {
    const device = router.json(Capability.Devices, member);
    const key = ({ params }: RequestContext) => params[0] ?? "";
    device.get("", (ctx) => ({ device: this.#store.get(key(ctx)) }));
    device.patch("", async (ctx) => ({ device: this.#store.update(key(ctx), await reportBody(ctx.req)) }));
    device.get("/logs", (ctx) => this.#store.logs(key(ctx), ...page(ctx.url, domain.health.logLimit)));
    device.post("/revoke", (ctx) => {
      const id = key(ctx);
      const device = this.#store.revoke(id);
      this.log.info("health device revoked", { deviceId: id });
      return { device };
    });
    device.post("/credential", (ctx) => {
      secure(ctx);
      return this.#store.rotate(key(ctx));
    });
    device.get("/i2c", (ctx) => {
      const [limit, before] = page(ctx.url, settings.i2c.historyLimit);
      if (limit > settings.i2c.historyLimit) throw new HealthError(400, "limit too large");
      return this.#store.i2c.logs(key(ctx), limit, before);
    });
    router.stream(member + "/i2c/events", Capability.Devices, (ctx) => {
      openCapture(this.#store.i2c, key(ctx), ctx);
    });
    device.post("/debug", (ctx) => this.#store.debug.view(key(ctx)));
    const configuration = "/configuration",
      fan = "/fan";
    device.get(configuration, (ctx) => ({ configuration: this.#store.configurations.get(key(ctx)) }));
    device.put(
      configuration,
      async (ctx) => {
        const owner = this.#store.configurations;
        const value = await reportBody(ctx.req);
        return { configuration: owner.write(key(ctx), value, ctx.req.headers["if-match"]) };
      },
      202,
    );
    device.get(fan, (ctx) => ({ fan: this.#store.fan.get(key(ctx)) }));
    device.put(fan, async (ctx) => ({ fan: this.#store.fan.write(key(ctx), await reportBody(ctx.req)) }), 202);
  }
}

function page({ searchParams }: URL, defaultLimit: number) {
  const before = searchParams.get("before");
  return [Number(searchParams.get("limit") ?? defaultLimit), before === null ? undefined : Number(before)] as const;
}
