// The hub's HTTP interface. Every client (the phone apps, a web panel,
// scripts) uses the same endpoints regardless of device brand. Each feature
// module lists its routes; the API resolves the caller once and checks every
// route's requirement through the authorization service before it runs.
import type { IncomingMessage, ServerResponse } from "node:http";
import { JsonShapeError, parseJson } from "./json.js";
import type { Log } from "./log.js";

import { HealthError } from "./health/store.js";
import type { MatterAdmin } from "./matter/nodes.js";
import { serveWeb } from "./web.js";
import { AccountError, isScope } from "./accounts.js";
import { AuthorizationService } from "./authorization.js";
import {
  HttpError,
  route,
  serveRoutes,
  requireSameOrigin,
  writeError,
  writeJSON,
  type FeatureModule,
  type RequestContext,
  type Route,
} from "./http.js";
import { OnboardingError } from "./onboarding.js";
import { SecretsError } from "./secrets.js";
import type { UserService } from "./users.js";

import { hostname, networkInterfaces } from "node:os";
import { HealthHttp } from "./health/http.js";
import { throughTunnel, visitorScheme } from "./limiter.js";
import { deploySettings } from "./settings.js";
import { CameraError, type Cameras } from "./cameras.js";
import { NodeError, delegationHeader, nodeQuery, type Federation } from "./federation.js";
import { BodyLimitError, requestBody } from "./request-body.js";
import { PicoError, type PicoRuns } from "./picos.js";
import { DelegatedPrincipal, MemberPrincipal, type Principal } from "./principal.js";

/** API paths served only to requests that did not come through the tunnel. */
const localOnlyPrefix = "/api/secrets";

/** What the API serves; the caller builds each part. */
export interface ApiParts {
  cameras: Cameras | null;
  picos: PicoRuns | null;
  federation: Federation;
  /** Resolves the caller of each request. */
  users: UserService;
  /** Routes that need no session, such as signing in. */
  publicRoutes: Route[];
  /** Feature modules; their routes need a session and each route's own requirement. */
  modules: FeatureModule[];
  /** Device health and device pings, or null when the hub keeps no health store. */
  health: HealthHttp | null;
  /** Whether Matter is connected, reported at /healthz. */
  matter: Pick<MatterAdmin, "ready">;
  log: Log;
}

/** Serves the hub API. */
export class Api {
  readonly #authorization = new AuthorizationService();
  readonly #users: UserService;
  readonly #public: Route[];
  readonly #authed: Route[];
  readonly #healthHttp: HealthHttp | null;
  readonly #matter: Pick<MatterAdmin, "ready">;
  readonly #log: Log;

  private readonly cameras: Cameras | null;
  private readonly picos: PicoRuns | null;
  private readonly federation: Federation;
  constructor(parts: ApiParts) {
    this.cameras = parts.cameras;
    this.picos = parts.picos;
    this.federation = parts.federation;
    this.#users = parts.users;
    this.#healthHttp = parts.health;
    this.#matter = parts.matter;
    this.#log = parts.log;
    this.#public = [route("GET", "/healthz", null, (ctx) => this.#health(ctx)), ...parts.publicRoutes];
    this.#authed = [
      route("GET", "/api/cameras", "cameras", (ctx) => this.#cameraList(ctx)),
      route("GET", "/api/cameras/{id}/hls/{file}", "cameras", (ctx) => this.#cameraMedia(ctx)),
      route("GET", "/api/cameras/{id}/history", "cameras", (ctx) => this.#cameraHistory(ctx)),
      route(
        "GET",
        "/api/cameras/{id}/events/{event}/{file}",
        "cameras",
        (ctx) => this.#cameraEventMedia(ctx),
        this.cameras?.monitoring?.config.history.maxMediaBytes,
      ),
      route("GET", "/api/cameras/{id}/recordings/{start}/snapshot.jpg", "cameras", (ctx) => this.#cameraSnapshot(ctx)),
      route(
        "GET",
        "/api/cameras/{id}/recordings/{start}/{end}/clip.mp4",
        "cameras",
        (ctx) => this.#cameraRecording(ctx),
        this.cameras?.monitoring?.config.history.maxMediaBytes,
      ),

      route("GET", "/api/host", "owner", (ctx) => this.#host(ctx)),
      route("GET", "/api/picos", "devices", (ctx) => this.#picoInventory(ctx)),
      route("GET", "/api/picos/catalog", "devices", (ctx) => this.#picoCatalog(ctx)),
      route("GET", "/api/picos/{targetId}/state", "devices", (ctx) => this.#picoState(ctx)),
      route("PUT", "/api/picos/{targetId}/configuration", "devices", (ctx) => this.#picoConfigure(ctx)),
      route("POST", "/api/picos/{targetId}/flash", "devices", (ctx) => this.#picoFlash(ctx)),
      route("GET", "/api/picos/runs/{runId}", "devices", (ctx) => this.#picoRun(ctx)),
      ...parts.modules.flatMap((module) => module.routes()),
    ];
  }

  /** Handles one request; pass it to http.createServer. Everything under /api/ except login needs auth. */
  readonly handle = (req: IncomingMessage, res: ServerResponse): void => {
    const scheme = visitorScheme(req);
    if (scheme === "http") {
      refuseCleartext(req, res);
      return;
    }
    if (scheme === "https") res.setHeader("Strict-Transport-Security", `max-age=${deploySettings.hstsMaxAgeSeconds}`);
    const gone = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) {
        gone.abort();
      }
    });
    this.#dispatch(req, res, gone.signal).catch((err: unknown) => {
      if (
        err instanceof OnboardingError ||
        err instanceof CameraError ||
        err instanceof NodeError ||
        err instanceof HttpError ||
        err instanceof HealthError ||
        err instanceof AccountError ||
        err instanceof SecretsError ||
        err instanceof PicoError
      ) {
        if (err instanceof HealthError && err.status === 429) res.setHeader("Retry-After", "15");
        writeError(res, err.status, err.message);
        return;
      }
      if (err instanceof BodyLimitError) {
        writeError(res, 413, err.message);
        return;
      }
      if (err instanceof JsonShapeError) {
        writeError(res, 400, `bad request body: ${err.message}`);
        return;
      }
      this.#log.error("request failed", { method: req.method, path: req.url, err });
      writeError(res, 500, "internal error");
    });
  };

  async #dispatch(req: IncomingMessage, res: ServerResponse, signal: AbortSignal): Promise<void> {
    const url = new URL(req.url ?? "/", "http://hub");
    const path = url.pathname;
    const local = this.federation.local;
    if (!local.enabled) throw new NodeError(403, "This node is disabled");
    if ((path === localOnlyPrefix || path.startsWith(`${localOnlyPrefix}/`)) && throughTunnel(req))
      throw new HttpError(403, "Secrets are available only from the home network or the tailnet");
    const route = this.#authed.find((candidate) => candidate.method === req.method && candidate.pattern.test(path));
    const capability = route?.requires ?? HealthHttp.capability(req);
    let principal: Principal | null;
    if (local.mode === "node") {
      if (this.federation.publicRequest(req)) {
        if (await this.#serve(this.#public, req, res, path, signal, false, null)) return;
        if (await this.#healthHttp?.handle(req, res, "signed-out")) return;
        throw new HttpError(404, "not found");
      }
      if (!isScope(capability)) throw new NodeError(403, "This node accepts delegated capabilities only");
      await this.federation.authenticate(req, capability);
      principal = new DelegatedPrincipal(capability);
    } else {
      if (req.headers[delegationHeader] !== undefined)
        throw new NodeError(403, "The gateway does not accept delegated requests");
      if (serveWeb(req, res)) return;
      principal = this.#users.resolve(req);
      if (isScope(capability)) {
        this.#authorization.require(principal, capability);
        const grants = principal instanceof MemberPrincipal ? principal.account.grants : null;
        const requested = url.searchParams.getAll(nodeQuery);
        if (requested.length > 1) throw new HttpError(400, "Select one node");
        const target = this.federation.target(grants, capability, requested[0] ?? null);
        if (!["GET", "HEAD"].includes(req.method ?? "")) requireSameOrigin(req);
        if (target.id !== local.id) {
          await this.federation.forward(req, res, target, capability, signal, route?.responseLimit);
          return;
        }
      }
    }
    if (
      await this.#healthHttp?.handle(req, res, this.#authorization.access(principal, "devices"), () => {
        if (local.mode === "node") return this.#authorization.access(principal, "devices");
        const current = this.#users.resolve(req);
        const allowed = this.#authorization.access(current, "devices");
        if (allowed !== "allowed") return allowed;
        const grants = current instanceof MemberPrincipal ? current.account.grants : null;
        return this.federation.available(grants, "devices").some((node) => node.id === local.id)
          ? "allowed"
          : "forbidden";
      })
    )
      return;
    if (await this.#serve(this.#public, req, res, path, signal, false, principal)) {
      return;
    }
    if (!path.startsWith("/api/")) {
      throw new HttpError(404, "not found");
    }
    if (principal === null) {
      throw new HttpError(401, "sign in first");
    }
    if (!(await this.#serve(this.#authed, req, res, path, signal, true, principal))) {
      throw new HttpError(404, "not found");
    }
  }

  /**
   * Runs the matching route once the principal meets its requirement. A path
   * served under another method is a 405 when strict.
   */
  async #serve(
    routes: Route[],
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    signal: AbortSignal,
    strict: boolean,
    principal: Principal | null,
  ): Promise<boolean> {
    return serveRoutes(routes, this.#authorization, { req, res, path, signal, principal }, strict);
  }
  #cameraList({ res }: RequestContext): Promise<void> {
    if (!this.cameras) throw new CameraError(503, "Camera streaming is unavailable on this hub");
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, {
      ...this.cameras.inventory(),
      node: { id: this.federation.local.id, name: this.federation.local.name },
    });
    return Promise.resolve();
  }

  async #cameraMedia({ req, res, params, signal }: RequestContext): Promise<void> {
    if (!this.cameras) throw new CameraError(503, "Camera streaming is unavailable on this hub");
    await this.cameras.media(req, res, params[0] ?? "", params[1] ?? "", signal);
  }

  #monitoring() {
    if (!this.cameras?.monitoring) throw new CameraError(503, "Camera monitoring is unavailable on this hub");
    return this.cameras.monitoring;
  }

  async #cameraHistory({ req, res, params, signal }: RequestContext): Promise<void> {
    const query = new URL(req.url ?? "/", "http://hub").searchParams;
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, await this.#monitoring().history(params[0] ?? "", query.get("before"), signal));
  }

  async #cameraEventMedia({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().eventMedia(req, res, params[0] ?? "", params[1] ?? "", params[2] ?? "", signal);
  }

  async #cameraRecording({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().recording(req, res, params[0] ?? "", params[1] ?? "", params[2] ?? "", signal);
  }

  async #cameraSnapshot({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().snapshot(req, res, params[0] ?? "", params[1] ?? "", signal);
  }

  async #health({ res }: RequestContext): Promise<void> {
    writeJSON(res, 200, { ok: true, matterConnected: this.#matter.ready });
    return Promise.resolve();
  }

  #images(): PicoRuns {
    if (!this.picos) throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
    return this.picos;
  }

  async #picoInventory({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      writeJSON(res, 200, await this.#images().inventory());
    } catch (error) {
      if (error instanceof PicoError) throw error;
      throw new PicoError(503, "USB discovery failed; check the imaging setup and retry");
    }
  }

  async #picoCatalog({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      writeJSON(res, 200, await this.#images().imager.catalog());
    } catch {
      throw new PicoError(503, "Image options could not load; check the imaging setup and retry");
    }
  }

  async #picoState({ res, params }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      writeJSON(res, 200, await this.#images().state(params[0] ?? ""));
    } catch (error) {
      if (error instanceof PicoError) throw error;
      throw new PicoError(503, "Installed settings could not load; retry or enter image settings manually");
    }
  }

  async #picoConfigure({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    res.setHeader("Cache-Control", "no-store");
    const images = this.#images();
    if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
      throw new PicoError(415, "use application/json");
    const value = parseJson((await requestBody(req, images.settings.maxRequestBytes)).toString("utf8"));
    writeJSON(res, 200, await images.configure(params[0] ?? "", value));
  }
  async #picoFlash({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    res.setHeader("Cache-Control", "no-store");
    const images = this.#images();
    if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
      throw new PicoError(415, "use application/json");
    const value = parseJson((await requestBody(req, images.settings.maxRequestBytes)).toString("utf8"));
    writeJSON(res, 202, { run: await images.start(params[0] ?? "", value) });
  }

  #picoRun({ res, params }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { run: this.#images().get(params[0] ?? "") });
    return Promise.resolve();
  }

  #host({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { hostname: hostname(), addresses: ipv4Addresses() });
    return Promise.resolve();
  }
}
function ipv4Addresses(): { interface: string; address: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter((entry) => entry.family === "IPv4" && !entry.internal)
      .map((entry) => ({ interface: name, address: entry.address })),
  );
}

/**
 * Answers a plain HTTP request that came through the tunnel: a page or asset
 * request is redirected to the same URL over HTTPS, anything else is refused
 * before its body or credentials are used.
 */
function refuseCleartext(req: IncomingMessage, res: ServerResponse): void {
  const host = req.headers.host ?? "";
  if ((req.method === "GET" || req.method === "HEAD") && /^[a-z0-9.-]+(:\d+)?$/i.test(host)) {
    res.writeHead(308, { Location: `https://${host}${req.url ?? "/"}`, "Cache-Control": "no-store" });
    res.end();
    return;
  }
  writeError(res, 403, "use HTTPS");
}
