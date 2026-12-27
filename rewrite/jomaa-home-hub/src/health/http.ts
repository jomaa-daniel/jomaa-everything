import { Capability, Entry, type RequestContext, type Router } from "../http/router.js";
import { reportBody, writeJSON } from "../http/message.js";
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
    const reports = (
      suffix: string,
      commit: (id: string, body: Readonly<Record<string, unknown>>, ctx: RequestContext) => void,
      limit?: number,
    ) => {
      router.post(member + suffix, Entry.Reporter, async (context) => {
        const id = this.#authenticate(context);
        const data = await reportBody(context.req, limit);
        context.signal.throwIfAborted();
        commit(id, data, context);
      });
    };
    reports("/health", (id, body, { res }) => {
      const status = this.#store.record(id, body);
      if (status.registered) this.log.info("health device registered", { deviceId: id });
      writeJSON(res, status.registered ? 201 : 200, { ok: true, ...status });
    });
    reports("/configuration/report", (id, { debug, ...report }, { res }) => {
      const command = this.#store.configurations.report(id, report);
      const capture = this.#debug.report(id, debug, String(report["installId"]), command.revision);
      writeJSON(res, 200, { ok: true, ...command, debug: capture });
    });
    reports("/fan/report", (id, data, { res }) => {
      writeJSON(res, 200, this.#store.fan.record(id, data));
    });
    reports(
      "/i2c",
      (id, data, { res }) => {
        const { duplicate } = this.#store.i2c.record(id, data);
        writeJSON(res, 200, { ok: true, duplicate });
      },
      settings.i2c.maxRequestBytes,
    );

    const granted = Capability.Devices;
    router.get(devices, granted, async ({ res }) => {
      writeJSON(res, 200, await this.catalog.diagnostics(this.#store));
    });
    router.get(devices + "/picos", granted, ({ res }) => {
      writeJSON(res, 200, { ...wiringCatalog(), devices: this.#store.picos() });
    });
    router.post(devices + "/picos/simulate", granted, async ({ req, res }) => {
      if (!this.local) throw new HealthError(404, "not found");
      writeJSON(res, 200, await simulate(await reportBody(req)));
    });
    router.post(devices + "/enroll", granted, async (context) => {
      secure(context);
      writeJSON(context.res, 201, this.#store.enroll(await reportBody(context.req)));
    });
    router.get(member, granted, ({ params: [id = ""], res }) => {
      writeJSON(res, 200, { device: this.#store.get(id) });
    });
    router.patch(member, granted, async ({ req, res, params: [id = ""] }) => {
      writeJSON(res, 200, { device: this.#store.update(id, await reportBody(req)) });
    });
    router.get(member + "/logs", granted, ({ params: [id = ""], res, url }) => {
      const q = url.searchParams;
      writeJSON(
        res,
        200,
        this.#store.logs(
          id,
          Number(q.get("limit") ?? domain.health.logLimit),
          q.has("before") ? Number(q.get("before")) : undefined,
        ),
      );
    });
    router.post(member + "/revoke", granted, ({ params: [id = ""], res }) => {
      writeJSON(res, 200, { device: this.#store.revoke(id) });
      this.log.info("health device revoked", { deviceId: id });
    });
    router.post(member + "/credential", granted, (context) => {
      secure(context);
      writeJSON(context.res, 200, this.#store.rotate(context.params[0] ?? ""));
    });
    router.get(member + "/i2c", granted, ({ url, params: [id = ""], res }) => {
      const q = url.searchParams;
      const limit = Number(q.get("limit") ?? settings.i2c.historyLimit);
      if (limit > settings.i2c.historyLimit) throw new HealthError(400, "limit too large");
      writeJSON(res, 200, this.#store.i2c.logs(id, limit, q.has("before") ? Number(q.get("before")) : undefined));
    });
    router.get(member + "/i2c/events", granted, (c) => {
      openCapture(this.#store.i2c, c.params[0] ?? "", c);
    });
    router.post(member + "/debug", granted, ({ res, params: [id = ""] }) => {
      writeJSON(res, 200, this.#debug.view(id));
    });
    router.get(member + "/configuration", granted, ({ res, params: [id = ""] }) => {
      writeJSON(res, 200, { configuration: this.#store.configurations.get(id) });
    });
    router.put(member + "/configuration", granted, async ({ req, res, params: [id = ""] }) => {
      writeJSON(res, 202, { configuration: this.#store.configurations.write(id, await reportBody(req)) });
    });
    router.get(member + "/fan", granted, ({ res, params: [id = ""] }) => {
      writeJSON(res, 200, { fan: this.#store.fan.get(id) });
    });
    router.put(member + "/fan", granted, async ({ req, res, params: [id = ""] }) => {
      writeJSON(res, 202, { fan: this.#store.fan.write(id, await reportBody(req)) });
    });
  }

  #authenticate({ req, params: [id = ""] }: RequestContext) {
    if (!isHTTPS(req)) throw new HealthError(426, "device health reports require HTTPS");
    const client = clientIP(req);
    if (!this.#limiter.allow(client).ok) throw new HealthError(429, "too many invalid device credentials");
    const authorization = req.headers.authorization;
    try {
      this.#store.authenticate(id, authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "");
      return id;
    } catch (error) {
      this.#limiter.fail(client);
      throw error;
    }
  }
}
