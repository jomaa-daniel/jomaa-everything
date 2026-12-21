import { moduleReportBytes } from "./pico-modules.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { refusal, type Access } from "../accounts.js";
import { isHTTPS, LoginLimiter, clientIP } from "../limiter.js";
import type { Log } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import type { Hub } from "../hub.js";
import type { Organization } from "../organization.js";
import { HealthError, type HealthStore } from "./store.js";
import { settings } from "../settings.js";
import { wiringCatalog } from "../pico-wiring.js";
import { requestBody } from "../request-body.js";
import { Connectivity } from "./connectivity.js";

/** Serves device health to sessions with the devices scope, while pings use only device credentials. */
export class HealthHttp {
  /** Route capability metadata; device-authenticated reports have no account scope. */
  static capability(req: IncomingMessage): "devices" | null | undefined {
    const path = new URL(req.url ?? "/", "http://hub").pathname;
    if (path !== "/api/devices" && !path.startsWith("/api/devices/")) return undefined;
    if (
      req.method === "POST" &&
      /^\/api\/devices\/[^/]+\/(health|i2c|fan\/report|configuration\/report|modules\/report|image\/(report|file))$/.test(
        path,
      )
    )
      return null;
    return "devices";
  }

  readonly #limiter = new LoginLimiter();
  readonly #connectivity: Connectivity;
  constructor(
    private readonly store: HealthStore,
    private readonly log: Log,
    private readonly matter: MatterAdmin,
    private readonly hub: Hub,
    private readonly organization: Organization | null,
    private readonly i2c = settings.i2c,
    private readonly page = settings.health,
  ) {
    this.#connectivity = new Connectivity(hub);
  }

  /** access is the caller's access to the devices scope; device pings authenticate with their own credentials. */
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    access: Access,
    currentAccess: () => Access = () => access,
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://hub");
    if (url.pathname !== "/api/devices" && !url.pathname.startsWith("/api/devices/")) return false;
    res.setHeader("Cache-Control", "no-store");
    const ping =
      /^\/api\/devices\/([^/]+)\/(health|i2c|fan\/report|configuration\/report|modules\/report|image\/(report|file))$/.exec(
        url.pathname,
      );
    if (ping && (ping[2] === "health" || req.method === "POST")) {
      if (req.method !== "POST") throw new HealthError(405, "method not allowed");
      // Forwarded HTTPS is trusted only from the existing local tunnel (limiter.ts).
      if (!isHTTPS(req)) throw new HealthError(426, "device health reports require HTTPS");
      const client = clientIP(req);
      if (!this.#limiter.allow(client).ok) throw new HealthError(429, "too many invalid device credentials");
      const id = decodeURIComponent(ping[1] ?? "");
      try {
        const authorization = req.headers.authorization;
        this.store.authenticate(id, authorization?.startsWith("Bearer ") ? authorization.slice(7) : "");
      } catch (err) {
        this.#limiter.fail(client);
        throw err;
      }
      if (ping[2] === "modules/report") {
        json(res, 200, { ok: true, ...this.store.modules.report(id, await body(req, moduleReportBytes())) });
      } else if (ping[2] === "image/report") {
        json(res, 200, { ok: true, ...this.store.images.report(id, await body(req)) });
      } else if (ping[2] === "image/file") {
        json(res, 200, { ok: true, ...this.store.images.file(id, await body(req)) });
      } else if (ping[2] === "configuration/report") {
        json(res, 200, { ok: true, ...this.store.configurations.report(id, await body(req)) });
      } else if (ping[2] === "fan/report") {
        json(res, 200, this.store.fan.record(id, await body(req)));
      } else if (ping[2] === "i2c") {
        const result = this.store.i2c.record(id, await body(req, this.i2c.maxRequestBytes));
        json(res, 200, { ok: true, duplicate: result.duplicate });
      } else {
        const result = this.store.record(id, await body(req));
        if (result.registered) this.log.info("health device registered", { deviceId: id });
        json(res, result.registered ? 201 : 200, { ok: true, ...result });
      }
      return true;
    }
    if (access === "signed-out") throw new HealthError(401, "sign in first");
    if (access === "forbidden") throw new HealthError(403, refusal("devices"));
    const capture = /^\/api\/devices\/([^/]+)\/i2c(?:\/(events))?$/.exec(url.pathname);
    if (capture) {
      if (req.method !== "GET") throw new HealthError(405, "method not allowed");
      const id = decodeURIComponent(capture[1] ?? "");
      if (capture[2] === "events") this.live(req, res, id, currentAccess);
      else {
        const limit = Number(url.searchParams.get("limit") ?? this.i2c.historyLimit);
        if (limit > this.i2c.historyLimit) throw new HealthError(400, "limit too large");
        json(
          res,
          200,
          this.store.i2c.logs(
            id,
            limit,
            url.searchParams.has("before") ? Number(url.searchParams.get("before")) : undefined,
          ),
        );
      }
      return true;
    }
    // Browser mutations must be same-origin; scripts use the Authorization header.
    if (!["GET", "HEAD"].includes(req.method ?? "")) {
      if (req.headers["sec-fetch-site"] === "cross-site") throw new HealthError(403, "cross-site request refused");
      const origin = req.headers.origin;
      if (origin) {
        let originHost: string;
        try {
          originHost = new URL(origin).host;
        } catch {
          throw new HealthError(403, "cross-site request refused");
        }
        if (originHost !== req.headers.host) throw new HealthError(403, "cross-site request refused");
      }
    }
    if (url.pathname === "/api/devices/picos" && req.method === "GET") {
      json(res, 200, {
        ...wiringCatalog(),
        devices: this.store
          .list()
          .filter(
            (device) =>
              device.latest?.firmware.startsWith("jomaa-pico-health/") || this.store.modules.get(device.id) !== null,
          )
          .map((device) => ({
            id: device.id,
            name: device.name,
            status: device.status,
            ip: this.store.modules.get(device.id)?.ip ?? device.latest?.ip ?? null,
            configuration: this.store.configurations.get(device.id),
            image: this.store.images.state(device.id),
          })),
      });
      return true;
    }
    const image = /^\/api\/devices\/([^/]+)\/image$/.exec(url.pathname);
    if (image) {
      const id = decodeURIComponent(image[1] ?? "");
      if (req.method === "GET") json(res, 200, this.store.images.state(id));
      else if (req.method === "POST") json(res, 202, { run: await this.store.images.start(id, await body(req)) });
      else throw new HealthError(405, "method not allowed");
      return true;
    }
    const module = /^\/api\/devices\/([^/]+)\/modules(?:\/([^/]+))?$/.exec(url.pathname);
    if (module) {
      const id = decodeURIComponent(module[1] ?? ""),
        name = decodeURIComponent(module[2] ?? "");
      if (req.method === "GET" && !name)
        json(res, 200, {
          report: this.store.modules.get(id),
          commands: this.store.modules.pending(id),
          catalog: wiringCatalog().features,
        });
      else if (req.method === "POST" && name)
        json(res, 202, await this.store.modules.control(id, name, await body(req)));
      else throw new HealthError(405, "method not allowed");
      return true;
    }
    const configuration = /^\/api\/devices\/([^/]+)\/configuration$/.exec(url.pathname);
    if (configuration) {
      const id = decodeURIComponent(configuration[1] ?? "");
      if (req.method === "GET") json(res, 200, { configuration: this.store.configurations.get(id) });
      else if (req.method === "PUT")
        json(res, 202, { configuration: this.store.configurations.write(id, await body(req)) });
      else throw new HealthError(405, "method not allowed");
      return true;
    }
    const fan = /^\/api\/devices\/([^/]+)\/fan$/.exec(url.pathname);
    if (fan) {
      const id = decodeURIComponent(fan[1] ?? "");
      if (req.method === "GET") json(res, 200, { fan: this.store.fan.get(id) });
      else if (req.method === "PUT") json(res, 202, { fan: this.store.fan.write(id, await body(req)) });
      else throw new HealthError(405, "method not allowed");
      return true;
    }
    if (url.pathname === "/api/devices") {
      if (req.method !== "GET") throw new HealthError(405, "method not allowed");
      json(res, 200, {
        goveeDevices: (await this.#connectivity.govee()).map((device) => {
          const groupIds = this.hub.directGroupsForTarget(device.id);
          return {
            ...device,
            assignedType: this.organization?.assignedType(`target:${device.id}`) ?? null,
            groupIds,
            groups: this.hub.groupNames(groupIds),
            type: "Light",
            capabilities: [
              "Power",
              ...(device.features.brightness ? ["Brightness"] : []),
              ...(device.features.color ? ["Color"] : []),
              ...(device.features.colorTemperature ? ["White temperature"] : []),
            ],
          };
        }),
        devices: this.store.list().map((device) => ({
          ...device,
          assignedType: this.organization?.assignedType(`health:${device.id}`) ?? null,
          groupIds: this.organization?.groups(`health:${device.id}`) ?? [],
          groups: this.hub.groupNames(this.organization?.groups(`health:${device.id}`) ?? []),
        })),
        matterNodes: this.matter.ready
          ? this.matter.nodes().map((node) => ({
              ...node,
              assignedType: this.organization?.assignedType(`matter:${node.nodeId}`) ?? null,
              groups: node.lightEndpoints.length
                ? this.hub.groupsForMatter(node.nodeId)
                : this.hub.groupNames(this.organization?.groups(`matter:${node.nodeId}`) ?? []),
              groupIds: node.lightEndpoints.length
                ? this.hub.directGroupsForMatter(node.nodeId)
                : (this.organization?.groups(`matter:${node.nodeId}`) ?? []),
            }))
          : [],
        matterConnected: this.matter.ready,
        retentionDays: this.store.retentionDays,
        health: this.page,
        i2c: {
          historyLimit: this.i2c.historyLimit,
          liveRows: this.i2c.liveRows,
          reconnectMilliseconds: this.i2c.reconnectMilliseconds,
        },
        groups: this.hub
          .list()
          .filter((target) => target.kind === "room")
          .map((group) => ({ id: group.id, name: group.name })),
      });
      return true;
    }
    if (url.pathname === "/api/devices/enroll" && req.method === "POST") {
      requireSecureCredential(req);
      json(res, 201, this.store.enroll(await body(req)));
      return true;
    }
    const match = /^\/api\/devices\/([^/]+)(?:\/(logs|revoke|credential))?$/.exec(url.pathname);
    if (!match) throw new HealthError(404, "not found");
    const id = decodeURIComponent(match[1] ?? "");
    const action = match[2];
    if (!action && req.method === "GET") json(res, 200, { device: this.store.get(id) });
    else if (!action && req.method === "PATCH") json(res, 200, { device: this.store.update(id, await body(req)) });
    else if (action === "logs" && req.method === "GET") {
      json(
        res,
        200,
        this.store.logs(
          id,
          Number(url.searchParams.get("limit") ?? 100),
          url.searchParams.has("before") ? Number(url.searchParams.get("before")) : undefined,
        ),
      );
    } else if (action === "revoke" && req.method === "POST") {
      json(res, 200, { device: this.store.revoke(id) });
      this.log.info("health device revoked", { deviceId: id });
    } else if (action === "credential" && req.method === "POST") {
      requireSecureCredential(req);
      json(res, 200, this.store.rotate(id));
    } else throw new HealthError(405, "method not allowed");
    return true;
  }

  private live(req: IncomingMessage, res: ServerResponse, id: string, currentAccess: () => Access): void {
    const snapshot = this.store.i2c.logs(id, this.i2c.liveRows);
    let closed = false;
    let blocked = false;
    const pending: [string, unknown][] = [];
    const close = () => {
      if (closed) return;
      closed = true;
      pending.length = 0;
      clearInterval(timer);
      unsubscribe();
      res.end();
    };
    const flush = () => {
      while (!closed && !blocked && pending.length) {
        if (currentAccess() !== "allowed") {
          res.write("event: denied\ndata: {}\n\n");
          close();
          return;
        }
        const next = pending.shift();
        if (next) blocked = !res.write(`event: ${next[0]}\ndata: ${JSON.stringify(next[1])}\n\n`);
      }
    };
    const send = (event: string, value: unknown) => {
      if (closed) return;
      if (currentAccess() !== "allowed") {
        res.write("event: denied\ndata: {}\n\n");
        close();
        return;
      }
      pending.push([event, value]);
      if (pending.length > this.i2c.liveRows) close();
      else flush();
    };
    const unsubscribe = this.store.i2c.subscribe(id, (entry) => {
      send("capture", entry);
    });
    res.on("close", close);
    res.on("error", close);
    res.on("drain", () => {
      blocked = false;
      flush();
    });
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(`retry: ${this.i2c.reconnectMilliseconds}\n\n`);
    const timer = setInterval(() => {
      send("keepalive", {});
    }, this.i2c.keepaliveSeconds * 1000);
    timer.unref();
    send("snapshot", snapshot);
    req.on("aborted", close);
  }
}

function requireSecureCredential(req: IncomingMessage): void {
  const address = req.socket.remoteAddress;
  if (!isHTTPS(req) && address !== "::1" && address !== "127.0.0.1" && address !== "::ffff:127.0.0.1") {
    throw new HealthError(426, "credential issuance requires HTTPS or local access");
  }
}

async function body(req: IncomingMessage, maxBytes = 4096): Promise<Record<string, unknown>> {
  if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
    throw new HealthError(415, "use application/json");
  const bytes = await requestBody(req, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new HealthError(400, "invalid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HealthError(400, "body must be a JSON object");
  return value as Record<string, unknown>;
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value) + "\n");
}
