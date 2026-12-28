// The hub's HTTP interface serves the web panel and scripts across device brands.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import { InvalidCommandError, noChange, RGB, type Command } from "./device.js";
import { NotFoundError, type Desired, type Hub } from "./hub.js";
import { Fields, JsonShapeError, parseJson } from "./json.js";
import { clientIP, isHTTPS, LoginLimiter, throughTunnel, visitorScheme } from "./limiter.js";
import type { Log } from "./log.js";
import { simulate } from "./health/pico-simulator.js";
import { wiringCatalog } from "./pico-wiring.js";
import { HealthHttp } from "./health/http.js";
import { HealthError, type HealthStore } from "./health/store.js";
import { MatterError, MatterNotReadyError, type MatterAdmin } from "./matter/nodes.js";
import { pages, serveWeb } from "./web.js";
import type { Clicks } from "./clicks.js";
import { assignMatterGroup, editLayout } from "./group-assignment.js";
import { OrganizationError, type Organization } from "./organization.js";
import type { EnvChange } from "./envfile.js";
import { SecretsError, type EnvFiles } from "./secrets.js";
import type { DeployWorkflow, GitHubCli } from "./redeploy.js";
import { deploySettings, settings } from "./settings.js";
import { Cameras, CameraError } from "./cameras.js";
import { Federation, NodeError, delegationHeader, nodeQuery } from "./federation.js";
import { BodyLimitError, requestBody } from "./request-body.js";
import { PicoError, type PicoRuns } from "../picos.js";
import {
  AccountError,
  isScope,
  passwordLength,
  refusal,
  scopes,
  sessionLifetimeMs,
  type Access,
  type Account,
  type Accounts,
  type Scope,
  type Grant,
} from "./accounts.js";

const authCookie = "hub_auth";
const commandTimeoutMs = 15_000;
const pairingTimeoutMs = 5 * 60_000;
const maxBodyBytes = 64 << 10;

/** A request the API refuses with a status and message. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Identifies the hub password without storing it. Owner sessions are bound to
 * it, so changing the password ends every owner session.
 */
export function ownerPasswordTag(password: string): string {
  return createHmac("sha256", password).update("jomaa-home-hub owner password v1").digest("hex");
}

/** API paths served only to requests that did not come through the tunnel. */
const localOnlyPrefix = "/api/secrets";

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

type Handler = (ctx: RequestContext) => Promise<void>;

/** The caller: an owner, an invited account, or a delegated node capability. */
type Principal =
  { kind: "owner" } | { kind: "account"; account: Account; scopes: Scope[] } | { kind: "delegated"; scope: Scope };

/**
 * What a route needs: a scope, the owner, or nothing beyond what its route
 * list needs (public routes need nothing; authed routes need a session).
 */
type Requirement = Scope | "owner" | null;

/** What the Secrets page edits and reruns. */
export interface SecretsAdmin {
  files: EnvFiles;
  workflow: DeployWorkflow;
  /** The source of the token that reruns the workflow. */
  cli: GitHubCli;
}

/** The optional hub services; null leaves the corresponding routes unavailable. */
export interface ApiServices {
  cameras?: Cameras | null;
  health: HealthStore | null;
  layoutPath: string | null;
  organization: Organization | null;
  secrets: SecretsAdmin | null;
  picos: PicoRuns | null;
}

interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: string[];
  /** Aborted when the client goes away. */
  signal: AbortSignal;
  principal: Principal | null;
}

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
  requires: Requirement;
  responseLimit: number | undefined;
}

function access(principal: Principal | null, requires: Requirement): Access {
  if (requires === null) return "allowed";
  if (principal === null) return "signed-out";
  if (principal.kind === "owner") return "allowed";
  if (principal.kind === "delegated") return requires === principal.scope ? "allowed" : "forbidden";
  return requires !== "owner" && principal.scopes.includes(requires) ? "allowed" : "forbidden";
}

function requireAccess(principal: Principal | null, requires: Requirement): void {
  const result = access(principal, requires);
  if (result === "allowed" || requires === null) return;
  if (result === "signed-out") throw new HttpError(401, "sign in first");
  if (requires === "owner") throw new HttpError(403, "Only the hub owner can manage accounts and invites");
  throw new HttpError(403, refusal(requires));
}

/** Serves the hub API. */
export class Api {
  readonly #passwordTag: string;
  /** Counts failed owner and account sign-ins separately. */
  readonly #ownerLimiter = new LoginLimiter();
  readonly #accountLimiter = new LoginLimiter();
  readonly #public: Route[];
  readonly #authed: Route[];
  readonly #healthHttp: HealthHttp | null;
  private readonly health: HealthStore | null;
  private readonly layoutPath: string | null;
  private readonly organization: Organization | null;
  private readonly secrets: SecretsAdmin | null;
  private readonly picos: PicoRuns | null;
  private readonly cameras: Cameras | null;
  #groupChange: Promise<void> = Promise.resolve();

  /**
   * password must be non-empty; the owner exchanges it for a session token at
   * POST /api/login. Invited accounts sign in with a username and password.
   */
  constructor(
    private readonly hub: Hub,
    private readonly matter: MatterAdmin,
    password: string,
    private readonly accounts: Accounts,
    private readonly clicks: Clicks,
    private readonly log: Log,
    services: ApiServices,
    private readonly federation: Federation = new Federation(),
  ) {
    this.health = services.health;
    this.layoutPath = services.layoutPath;
    this.organization = services.organization;
    this.secrets = services.secrets;
    this.picos = services.picos;
    this.cameras = services.cameras ?? null;
    this.#passwordTag = ownerPasswordTag(password);
    this.#healthHttp = services.health
      ? new HealthHttp(services.health, log.with({ component: "device-health" }), matter, hub, services.organization)
      : null;
    const route = (
      method: string,
      path: string,
      requires: Requirement,
      handler: Handler,
      responseLimit?: number,
    ): Route => ({
      method,
      pattern: new RegExp(
        "^" +
          path
            .split(/(\{\w+\})/)
            .map((part) => (/^\{\w+\}$/.test(part) ? "([^/]+)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
            .join("") +
          "$",
      ),
      handler: handler.bind(this),
      requires,
      responseLimit,
    });
    this.#public = [
      route("GET", "/healthz", null, this.#health),
      route("POST", "/api/login", null, this.#login),
      route("POST", "/api/logout", null, this.#logout),
      route("POST", "/api/invites/check", null, this.#inviteCheck),
      route("POST", "/api/join", null, this.#join),
      route("GET", "/api/prefetch", null, this.#prefetch),
      route("POST", "/api/clicks", null, this.#click),
    ];
    this.#authed = [
      route("GET", "/api/session", null, this.#session),
      route("GET", "/api/cameras", "cameras", this.#cameraList),
      route("GET", "/api/cameras/{id}/hls/{file}", "cameras", this.#cameraMedia),
      route("GET", "/api/cameras/{id}/history", "cameras", this.#cameraHistory),
      route(
        "GET",
        "/api/cameras/{id}/events/{event}/{file}",
        "cameras",
        this.#cameraEventMedia,
        this.cameras?.monitoring?.config.history.maxMediaBytes,
      ),
      route("GET", "/api/cameras/{id}/recordings/{start}/snapshot.jpg", "cameras", this.#cameraSnapshot),
      route(
        "GET",
        "/api/cameras/{id}/recordings/{start}/{end}/clip.mp4",
        "cameras",
        this.#cameraRecording,
        this.cameras?.monitoring?.config.history.maxMediaBytes,
      ),
      route("GET", "/api/nodes", null, this.#nodes),
      route("GET", "/api/host", "owner", this.#host),
      route("GET", "/api/picos", "devices", this.#picoInventory),
      route("GET", "/api/picos/catalog", "devices", this.#picoCatalog),
      route("GET", "/api/picos/{targetId}/state", "devices", this.#picoState),
      route("PUT", "/api/picos/{targetId}/configuration", "devices", this.#picoConfigure),
      route("POST", "/api/picos/{targetId}/flash", "devices", this.#picoFlash),
      route("GET", "/api/picos/runs/{runId}", "devices", this.#picoRun),
      route("POST", "/api/pico-boards", "owner", this.#shareBoard),
      route("GET", "/api/pico-boards", "pico", this.#boardList),
      route("GET", "/api/pico-boards/{id}", "pico", this.#sharedBoard),
      route("POST", "/api/pico-boards/{id}/simulate", "pico", this.#simulateSharedBoard),
      route("DELETE", "/api/pico-boards/{id}", "owner", this.#revokeBoard),
      route("GET", "/api/invites", "owner", this.#inviteList),
      route("POST", "/api/invites", "owner", this.#inviteCreate),
      route("GET", "/api/invites/{id}", "owner", this.#inviteDetail),
      route("PATCH", "/api/invites/{id}", "owner", this.#inviteExpiration),
      route("PUT", "/api/invites/{id}/grants", "owner", this.#inviteGrants),
      route("DELETE", "/api/invites/{id}", "owner", this.#inviteRevoke),
      route("GET", "/api/accounts", "owner", this.#accountList),
      route("PUT", "/api/accounts/{username}/grants", "owner", this.#accountGrants),
      route("DELETE", "/api/accounts/{username}", "owner", this.#accountDelete),
      route("GET", "/api/secrets", "owner", this.#secretsList),
      route("PUT", "/api/secrets", "owner", this.#secretsSave),
      route("POST", "/api/secrets/reveal", "owner", this.#secretsReveal),
      route("POST", "/api/secrets/redeploy", "owner", this.#redeploy),
      route("GET", "/api/secrets/redeploy/{runId}", "owner", this.#redeployStatus),
      route("GET", "/api/targets", "lights", this.#listTargets),
      route("GET", "/api/manage", "manage", this.#manageRead),
      route("POST", "/api/manage", "manage", this.#manageWrite),
      route("GET", "/api/targets/{id}/state", "lights", this.#targetState),
      route("POST", "/api/targets/{id}/command", "lights", this.#command),
      route("POST", "/api/targets/{id}/sync", "lights", this.#sync),
      route("GET", "/api/matter/nodes", "devices", this.#matterNodes),
      route("GET", "/api/matter/discover", "devices", this.#matterDiscover),
      route("POST", "/api/matter/register", "devices", this.#matterRegister),
      route("PATCH", "/api/matter/nodes/{nodeId}/name", "devices", this.#matterRename),
      route("PATCH", "/api/matter/nodes/{nodeId}/group", "devices", this.#matterGroup),
      route("DELETE", "/api/matter/nodes/{nodeId}", "devices", this.#matterRemove),
      route("POST", "/api/matter/commission", "devices", this.#matterCommission),
      route("POST", "/api/matter/wifi", "devices", this.#matterWiFi),
      route("POST", "/api/matter/thread", "devices", this.#matterThread),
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
      this.log.error("request failed", { method: req.method, path: req.url, err });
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
      principal = { kind: "delegated", scope: capability };
    } else {
      if (req.headers[delegationHeader] !== undefined)
        throw new NodeError(403, "The gateway does not accept delegated requests");
      if (serveWeb(req, res)) return;
      principal = this.#principal(req);
      if (isScope(capability)) {
        requireAccess(principal, capability);
        const grants = principal?.kind === "account" ? principal.account.grants : null;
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
      await this.#healthHttp?.handle(req, res, access(principal, "devices"), () => {
        if (local.mode === "node") return access(principal, "devices");
        const current = this.#principal(req);
        const allowed = access(current, "devices");
        if (allowed !== "allowed") return allowed;
        const grants = current?.kind === "account" ? current.account.grants : null;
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
    let pathMatched = false;
    for (const r of routes) {
      const m = r.pattern.exec(path);
      if (!m) {
        continue;
      }
      pathMatched = true;
      if (r.method === req.method) {
        requireAccess(principal, r.requires);
        await r.handler({ req, res, params: m.slice(1).map(decodeParam), signal, principal });
        return true;
      }
    }
    if (strict && pathMatched) {
      throw new HttpError(405, "method not allowed");
    }
    return false;
  }

  #principal(req: IncomingMessage): Principal | null {
    const token = requestToken(req);
    if (token === "") return null;
    if (this.accounts.isOwnerSession(token, this.#passwordTag)) return { kind: "owner" };
    const account = this.accounts.session(token);
    return account
      ? {
          kind: "account",
          account,
          scopes: [...new Set(this.federation.available(account.grants).flatMap((node) => node.scopes))],
        }
      : null;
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
    writeJSON(res, 200, { ok: true, matterConnected: this.matter.ready });
    return Promise.resolve();
  }

  #images(): PicoRuns {
    if (!this.picos) throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
    return this.picos;
  }

  async #picoInventory({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      const inventory = await this.#images().inventory();
      const names = new Map(this.health?.picos().map(({ uniqueId, name }) => [uniqueId, name]));
      const targets = inventory.targets.map((target) => ({
        ...target,
        name: (target.uniqueId && names.get(target.uniqueId)) ?? target.name,
      }));
      writeJSON(res, 200, { ...inventory, targets });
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

  /**
   * Without a username the password is the hub password; with one it is that
   * account's password. A previous account session on the request ends.
   */
  async #login({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const body = (await readBody(req)).only("username", "password");
    const username = body.string("username");
    const password = body.string("password") ?? "";
    const client = clientIP(req);
    const limiter = username === null ? this.#ownerLimiter : this.#accountLimiter;
    const attempt = limiter.begin(client);
    if (!attempt.ok) {
      res.setHeader("Retry-After", String(Math.trunc(attempt.waitMs / 1000) + 1));
      throw new HttpError(429, "too many failed sign-ins; try again later");
    }
    let token: string | null = null;
    if (username === null) {
      if (sameSecret(ownerPasswordTag(password), this.#passwordTag))
        token = this.accounts.createOwnerSession(this.#passwordTag);
    } else {
      const account = await this.accounts.verify(username, password);
      if (account) token = this.accounts.createSession(account.username);
    }
    attempt.finish(token !== null);
    if (token === null) {
      this.log.warn("failed sign-in", { client, account: username !== null });
      throw new HttpError(401, username === null ? "wrong password" : "wrong username or password");
    }
    this.#endSession(req);
    signIn(req, res, token);
    writeJSON(res, 200, { token });
  }

  async #logout({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    this.#endSession(req);
    res.setHeader("Set-Cookie", cookie("", 0, isHTTPS(req)));
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  #endSession(req: IncomingMessage): void {
    const token = requestToken(req);
    if (token !== "") this.accounts.endSession(token);
  }

  #session({ req, res, principal }: RequestContext): Promise<void> {
    if (principal === null || principal.kind === "delegated") throw new HttpError(401, "sign in first");
    const granted = this.federation.available(principal.kind === "owner" ? null : principal.account.grants);
    const requested = new URL(req.url ?? "/", "http://hub").searchParams.get(nodeQuery);
    if (requested !== null && !granted.some((node) => node.id === requested))
      throw new HttpError(403, "Node access refused");
    const effective = [
      ...new Set(granted.filter((node) => requested === null || node.id === requested).flatMap((node) => node.scopes)),
    ];
    writeJSON(
      res,
      200,
      principal.kind === "owner"
        ? { owner: true, username: null, scopes: effective }
        : { owner: false, username: principal.account.username, scopes: effective },
    );
    return Promise.resolve();
  }

  #host({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { hostname: hostname(), addresses: ipv4Addresses() });
    return Promise.resolve();
  }

  #nodes({ res, principal }: RequestContext): Promise<void> {
    if (principal === null || principal.kind === "delegated") throw new HttpError(401, "sign in first");
    writeJSON(res, 200, {
      owner: principal.kind === "owner",
      nodes: this.federation.available(principal.kind === "owner" ? null : principal.account.grants),
      routing: this.federation.config.routing,
    });
    return Promise.resolve();
  }

  /**
   * The pages the requester can open, most-clicked first, with the files each
   * loads and how many prefetches a page runs at once. Signed-out requesters
   * get every page, since each offers its sign-in.
   */
  async #prefetch({ res, principal }: RequestContext): Promise<void> {
    const counts = this.clicks.counts();
    const open = pages
      .filter(
        (page) =>
          principal === null ||
          (page.access !== null && typeof page.access === "object"
            ? page.access.some((scope) => access(principal, scope) === "allowed")
            : access(principal, page.access) === "allowed"),
      )
      .map((page) => ({ path: page.path, clicks: counts.get(page.path) ?? 0, assets: page.assets }))
      .sort((a, b) => b.clicks - a.clicks);
    writeJSON(res, 200, { concurrency: settings.prefetch.concurrency, pages: open });
    return Promise.resolve();
  }

  /** Counts a followed link to a hub page. */
  async #click({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const path = (await readBody(req)).only("path").required("path").string("path");
    const page = pages.find((candidate) => candidate.path === path);
    if (page === undefined) throw new HttpError(404, "unknown page");
    this.clicks.record(page.path);
    writeJSON(res, 200, { ok: true });
  }

  async #shareBoard({ req, res }: RequestContext) {
    requireSameOrigin(req);
    const body = (await readBody(req))
      .only("username", "drawing", "simulation")
      .required("username", "drawing", "simulation");
    const drawing = body.value("drawing");
    new Fields(drawing, "drawing")
      .only("items", "settings", "positions", "power", "grid", "wiring", "zoom", "outputs", "controls")
      .required("wiring", "items", "power", "settings");
    const simulation = body.value("simulation");
    const inputs = new Fields(simulation, "simulation");
    const username = body.string("username");
    const node = this.federation.local.id;
    this.federation.validateGrants([{ node, scopes: ["pico"] }]);
    await simulate(simulation);
    const snapshot = JSON.stringify({ drawing, transport: inputs.string("transport") });
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 201, this.accounts.shareBoard(node, username, snapshot));
  }

  #boardUser(principal: Principal | null) {
    if (!principal || principal.kind === "delegated") throw new HttpError(403, "An account is required");
    return principal.kind === "owner" ? null : principal.account.username;
  }

  async #boardList({ res, principal }: RequestContext) {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { boards: this.accounts.boards(this.#boardUser(principal)) });
    return Promise.resolve();
  }

  async #sharedBoard({ res, principal, params }: RequestContext) {
    res.setHeader("Cache-Control", "no-store");
    const snapshot = parseJson(this.accounts.board(params[0] ?? "", this.#boardUser(principal)));
    writeJSON(res, 200, { snapshot, catalog: wiringCatalog() });
    return Promise.resolve();
  }

  async #simulateSharedBoard({ req, res, principal, params }: RequestContext) {
    requireSameOrigin(req);
    this.accounts.board(params[0] ?? "", this.#boardUser(principal));
    const body = (await readBody(req)).only("simulation").required("simulation");
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, await simulate(body.value("simulation")));
  }

  async #revokeBoard({ req, res, params }: RequestContext) {
    requireSameOrigin(req);
    this.accounts.revokeBoard(params[0] ?? "");
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  async #inviteCheck({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const token = (await readBody(req)).only("token").string("token") ?? "";
    writeJSON(res, 200, { expiresAt: this.accounts.openInvite(token).expiresAt, passwordLength });
  }

  /** Creates an account from an invite; the caller's session is unchanged. */
  async #join({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const body = (await readBody(req)).only("token", "username", "password");
    const account = await this.accounts.join(
      body.string("token") ?? "",
      body.string("username") ?? "",
      body.string("password") ?? "",
    );
    this.log.info("account created", { username: account.username });
    const nodes = this.federation.available(account.grants);
    const destinations = pages.flatMap((page) => {
      const required =
        page.access !== null && typeof page.access === "object"
          ? page.access
          : isScope(page.access)
            ? [page.access]
            : [];
      return nodes
        .filter((node) => required.some((scope) => node.scopes.includes(scope)))
        .map((node) => {
          const bound = required.some(
            (scope) => node.scopes.includes(scope) && this.federation.config.routing[scope] === "account",
          );
          return {
            href: bound ? page.path : `${page.path}?${new URLSearchParams({ [nodeQuery]: node.id }).toString()}`,
            name: bound ? page.name : `${page.name} · ${node.name}`,
          };
        });
    });
    writeJSON(res, 201, { account, destinations });
  }

  async #inviteList({ res }: RequestContext): Promise<void> {
    writeJSON(res, 200, { invites: this.accounts.invites() });
    return Promise.resolve();
  }

  async #inviteDetail({ res, params }: RequestContext): Promise<void> {
    const id = params[0] ?? "";
    const invite = this.accounts.invite(id);
    const candidate = invite.account ? this.accounts.account(invite.account.username) : null;
    const account = candidate?.createdAt === invite.account?.createdAt ? candidate : null;
    writeJSON(res, 200, { invite, account, activity: this.accounts.inviteActivity(id) });
    return Promise.resolve();
  }

  async #inviteExpiration({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const expiresAt = (await readBody(req)).only("expiresAt").required("expiresAt").int("expiresAt");
    if (expiresAt === null) throw new HttpError(400, "expiresAt must be a whole-number timestamp");
    writeJSON(res, 200, { invite: this.accounts.setInviteExpiration(params[0] ?? "", expiresAt) });
  }

  async #inviteGrants({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const grants = this.#readGrants((await readBody(req)).only("grants").required("grants"));
    writeJSON(res, 200, { invite: this.accounts.setInviteGrants(params[0] ?? "", grants) });
  }

  /** Returns the invite's token once; the page turns it into a share link. */
  async #inviteCreate({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const grants = this.#readGrants((await readBody(req)).only("grants"));
    writeJSON(res, 201, this.accounts.createInvite(grants));
  }

  async #inviteRevoke({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    this.accounts.revokeInvite(params[0] ?? "");
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  async #accountList({ res }: RequestContext): Promise<void> {
    writeJSON(res, 200, {
      accounts: this.accounts.accounts(),
      invites: this.accounts.invites(),
      scopes,
      nodes: this.federation.available(null),
      routing: this.federation.config.routing,
    });
    return Promise.resolve();
  }

  #readGrants(body: Fields): Grant[] {
    if (!Array.isArray(body.value("grants"))) throw new HttpError(400, "grants must be a list");
    const grants = body.list("grants").map((value): Grant => {
      const grant = new Fields(value, "grant").only("node", "scopes").required("node", "scopes");
      if (!Array.isArray(grant.value("scopes"))) throw new HttpError(400, "scopes must be a list");
      const granted = grant.list("scopes").map((scope) => {
        if (!isScope(scope)) throw new HttpError(400, `unknown scope ${JSON.stringify(scope)}`);
        return scope;
      });
      return { node: grant.string("node") ?? "", scopes: [...new Set(granted)] };
    });
    this.federation.validateGrants(grants);
    return grants;
  }

  async #accountGrants({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const grants = this.#readGrants((await readBody(req)).only("grants").required("grants"));
    const account = this.accounts.setGrants(params[0] ?? "", grants);
    this.log.info("account grants changed", { username: account.username, grants: account.grants });
    writeJSON(res, 200, { account });
  }

  async #accountDelete({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const username = params[0] ?? "";
    this.accounts.deleteAccount(username);
    this.log.info("account deleted", { username });
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  #secretsAdmin(): SecretsAdmin {
    if (!this.secrets) throw new HttpError(503, "Secrets are unavailable");
    return this.secrets;
  }

  /**
   * Checks the hub password sent with a Secrets request, in constant time and
   * under the owner sign-in rate limit.
   */
  #confirmOwner(req: IncomingMessage, res: ServerResponse, password: string): void {
    const client = clientIP(req);
    const attempt = this.#ownerLimiter.begin(client);
    if (!attempt.ok) {
      res.setHeader("Retry-After", String(Math.trunc(attempt.waitMs / 1000) + 1));
      throw new HttpError(429, "too many wrong passwords; try again later");
    }
    const passed = sameSecret(ownerPasswordTag(password), this.#passwordTag);
    attempt.finish(passed);
    if (!passed) {
      this.log.warn("wrong hub password on the Secrets page", { client });
      throw new HttpError(403, "wrong password");
    }
  }

  async #secretsList({ res }: RequestContext): Promise<void> {
    const { files, cli } = this.#secretsAdmin();
    const [listed, token] = await Promise.all([files.list(), cli.token()]);
    writeJSON(res, 200, {
      files: listed,
      redeploy: {
        available: "token" in token,
        unavailable: "unavailable" in token ? token.unavailable : null,
        pollSeconds: settings.secrets.redeployPollSeconds,
      },
    });
  }

  async #secretsReveal({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const { files } = this.#secretsAdmin();
    const body = (await readBody(req)).only("file", "key", "password").required("file", "key", "password");
    this.#confirmOwner(req, res, body.string("password") ?? "");
    const file = body.string("file") ?? "";
    const key = body.string("key") ?? "";
    const value = await files.reveal(file, key);
    this.log.info("secret revealed", { file, key });
    writeJSON(res, 200, { value });
  }

  async #secretsSave({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const { files } = this.#secretsAdmin();
    const body = (await readBody(req)).only("file", "changes", "password").required("file", "changes", "password");
    if (!Array.isArray(body.value("changes"))) throw new HttpError(400, "changes must be a list");
    const changes = body.list("changes").map((item, index): EnvChange => {
      const change = new Fields(item, `changes[${index}]`).only("key", "value", "delete").required("key");
      const key = change.string("key") ?? "";
      if (change.has("delete")) {
        if (change.bool("delete") !== true || change.has("value"))
          throw new HttpError(400, `changes[${index}] must be {key, value} or {key, delete: true}`);
        return { key, delete: true };
      }
      const value = change.required("value").string("value");
      if (value === null) throw new HttpError(400, `changes[${index}] value must be a string`);
      return { key, value };
    });
    this.#confirmOwner(req, res, body.string("password") ?? "");
    const file = body.string("file") ?? "";
    await files.save(file, changes);
    this.log.info("secrets saved", { file, keys: changes.map((change) => change.key) });
    writeJSON(res, 200, { files: await files.list() });
  }

  async #redeployToken(): Promise<{ token: string; workflow: DeployWorkflow }> {
    const { cli, workflow } = this.#secretsAdmin();
    const token = await cli.token();
    if ("unavailable" in token) {
      this.log.warn("redeploy unavailable", { reason: token.unavailable });
      throw new HttpError(409, `redeploy is unavailable: ${token.unavailable}`);
    }
    return { token: token.token, workflow };
  }

  async #redeploy({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const body = (await readBody(req)).only("password").required("password");
    this.#confirmOwner(req, res, body.string("password") ?? "");
    const { token, workflow } = await this.#redeployToken();
    const run = await workflow.rerunLatest(token);
    this.log.info("redeploy requested", { run: run.id, attempt: run.attempt });
    writeJSON(res, 202, run);
  }

  async #redeployStatus({ res, params }: RequestContext): Promise<void> {
    const raw = params[0] ?? "";
    const id = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) throw new HttpError(400, "invalid run ID");
    const { token, workflow } = await this.#redeployToken();
    writeJSON(res, 200, await workflow.run(token, id));
  }

  async #listTargets({ res }: RequestContext): Promise<void> {
    writeJSON(res, 200, { targets: this.hub.list() });
    return Promise.resolve();
  }

  #managementDevices() {
    const organization = this.organization;
    const targets = this.hub.list();
    const lights = targets
      .filter((target) => target.kind === "govee")
      .map((target) => ({
        key: `target:${target.id}`,
        name: target.name,
        source: "govee",
        reportedType: "Light",
        capabilities: [
          "Power",
          ...(target.features.brightness ? ["Brightness"] : []),
          ...(target.features.color ? ["Color"] : []),
          ...(target.features.colorTemperature ? ["White temperature"] : []),
        ],
        typeId: organization?.assignedType(`target:${target.id}`)?.id ?? null,
        groupIds: this.hub.directGroupsForTarget(target.id),
      }));
    const nodes = (this.matter.ready ? this.matter.nodes() : []).map((node) => ({
      key: `matter:${node.nodeId}`,
      name: node.label || node.product || `Matter device ${node.nodeId}`,
      source: "matter",
      reportedType: node.type,
      capabilities: node.capabilities,
      typeId: organization?.assignedType(`matter:${node.nodeId}`)?.id ?? null,
      groupIds: node.lightEndpoints.length
        ? this.hub.directGroupsForMatter(node.nodeId)
        : (organization?.groups(`matter:${node.nodeId}`) ?? []),
    }));
    const reporters = (this.health?.list() ?? []).map((device) => ({
      key: `health:${device.id}`,
      name: device.name,
      source: "health",
      reportedType: "Health reporter",
      capabilities: device.capabilities,
      typeId: organization?.assignedType(`health:${device.id}`)?.id ?? null,
      groupIds: organization?.groups(`health:${device.id}`) ?? [],
    }));
    return [...lights, ...nodes, ...reporters];
  }

  async #manageRead({ res }: RequestContext): Promise<void> {
    if (!this.organization) throw new HttpError(503, "Management is unavailable");
    writeJSON(res, 200, {
      types: this.organization.types(),
      matterConnected: this.matter.ready,
      groups: this.hub.list().filter((target) => target.kind === "room"),
      devices: this.#managementDevices(),
    });
    return Promise.resolve();
  }

  async #manageWrite({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const organization = this.organization;
    const path = this.layoutPath;
    if (!organization || !path) throw new HttpError(503, "Management is unavailable");
    const fields = await readBody(req);
    const change = this.#groupChange.then(async () => {
      await this.#manageAction(fields, organization, path);
    });
    this.#groupChange = change.catch(() => {});
    await change;
    writeJSON(res, 200, { ok: true });
  }

  async #manageAction(fields: Fields, organization: Organization, path: string): Promise<void> {
    const action = fields.string("action") ?? "";
    try {
      if (action === "type.create") organization.createType(fields.only("action", "name").string("name") ?? "");
      else if (action === "type.rename")
        organization.renameType(fields.only("action", "id", "name").string("id") ?? "", fields.string("name") ?? "");
      else if (action === "type.delete") organization.deleteType(fields.only("action", "id").string("id") ?? "");
      else if (["group.create", "group.rename", "group.delete"].includes(action)) {
        fields.only("action", "id", "name");
        const id = fields.string("id");
        const name = (fields.string("name") ?? "").trim();
        if (action !== "group.delete" && (!name || name.length > 80))
          throw new HttpError(400, "Name must contain 1 to 80 characters");
        await this.#applyLayout(path, { action, id, name });
        if (action === "group.delete" && id) organization.removeGroup(id);
      } else if (action === "device.rename") {
        fields.only("action", "key", "name").required("key", "name");
        const key = fields.string("key") ?? "";
        const device = this.#managementDevices().find((device) => device.key === key && device.source === "govee");
        if (!device) throw new HttpError(400, "Govee device not found");
        const name = (fields.string("name") ?? "").trim();
        if (!name || name.length > 80) throw new HttpError(400, "Name must contain 1 to 80 characters");
        await this.#applyLayout(path, { action, id: key.slice("target:".length), name });
      } else if (action === "device.assign") {
        fields.only("action", "key", "typeId", "groupIds").required("key");
        if (!fields.has("typeId") && !fields.has("groupIds"))
          throw new HttpError(400, "No assignment changes supplied");
        const key = fields.string("key") ?? "";
        const device = this.#managementDevices().find((device) => device.key === key);
        if (!device) throw new HttpError(400, "Device not found");
        const typeId = fields.string("typeId");
        if (fields.has("groupIds") && !Array.isArray(fields.value("groupIds")))
          throw new HttpError(400, "groupIds must be a list");
        if (fields.has("typeId") && typeId !== null && !organization.types().some((type) => type.id === typeId))
          throw new HttpError(400, "Type not found");
        const groupIds = fields.list("groupIds").map((value) => {
          if (typeof value !== "string") throw new HttpError(400, "Invalid group");
          return value;
        });
        const available = this.hub
          .list()
          .filter((target) => target.kind === "room")
          .map((group) => group.id);
        if (groupIds.some((id) => !available.includes(id))) throw new HttpError(400, "Group not found");
        const node =
          device.source === "matter" ? this.matter.nodes().find((node) => `matter:${node.nodeId}` === key) : undefined;
        if (fields.has("groupIds") && (device.source === "govee" || node?.lightEndpoints.length)) {
          await this.#applyLayout(path, {
            action: "assign",
            nodeId: node?.nodeId ?? null,
            endpoints: node?.lightEndpoints ?? [],
            name: device.name,
            groupIds,
            targetIds: device.source === "govee" ? [key.slice(7)] : [],
          });
        } else if (fields.has("groupIds")) organization.assignGroups(key, groupIds);
        if (fields.has("typeId")) organization.assign(key, typeId);
      } else throw new HttpError(400, "Unknown management action");
    } catch (error) {
      if (error instanceof JsonShapeError || error instanceof HttpError) throw error;
      if (error instanceof OrganizationError) throw new HttpError(400, error.message);
      this.log.error("management update failed", { action, error });
      throw new HttpError(500, "Management update failed. Refresh and try again.");
    }
  }

  async #applyLayout(path: string, operation: Record<string, unknown>): Promise<void> {
    try {
      this.hub.reload(await editLayout(path, operation));
    } catch (error) {
      this.log.warn("layout update failed", { operation: operation["action"], error });
      throw new HttpError(409, "Group changes could not be saved. Refresh and try again.");
    }
  }

  async #targetState({ res, params, signal }: RequestContext): Promise<void> {
    const result = await this.#hubCall(() => this.hub.state(params[0] ?? "", withTimeout(signal, commandTimeoutMs)));
    writeJSON(res, 200, result);
  }

  /**
   * Answers 200 with the devices that didn't take the command, by id; the map
   * is empty when every device took it.
   */
  async #command({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("on", "brightness", "colorTemperaturePct", "color", "clientId", "revision");
    const color = body.string("color");
    const id = params[0] ?? "";
    const failed = await this.#hubCall(() => {
      const cmd: Command = {
        ...noChange,
        on: body.bool("on"),
        brightness: body.int("brightness"),
        colorTemperaturePct: body.int("colorTemperaturePct"),
        color: color === null ? null : RGB.parse(color),
      };
      return this.hub.command(
        id,
        cmd,
        body.string("clientId") ?? "",
        body.int("revision"),
        withTimeout(signal, commandTimeoutMs),
      );
    });
    if (Object.keys(failed).length > 0) this.log.warn("command partly failed", { target: id, failed });
    writeJSON(res, 200, { failed });
  }

  async #sync({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("clientId", "revision", "on", "brightness", "colorTemperaturePct");
    const want: Desired = {
      clientId: body.string("clientId") ?? "",
      revision: body.int("revision"),
      on: body.bool("on"),
      brightness: body.int("brightness"),
      colorTemperaturePct: body.int("colorTemperaturePct"),
    };
    const result = await this.#hubCall(() =>
      this.hub.sync(params[0] ?? "", want, withTimeout(signal, commandTimeoutMs)),
    );
    writeJSON(res, 200, result);
  }

  async #matterNodes({ res }: RequestContext): Promise<void> {
    const nodes = await this.#matterCall(() => Promise.resolve(this.matter.nodes()));
    writeJSON(res, 200, { nodes });
  }

  async #matterDiscover({ res, signal }: RequestContext): Promise<void> {
    const devices = await this.#matterCall(() => this.matter.discover(withTimeout(signal, commandTimeoutMs)));
    writeJSON(res, 200, { devices });
  }

  async #matterRegister({ req, res, signal }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const body = (await readBody(req)).only("code", "instanceName");
    const raw = (body.string("code") ?? "").trim();
    const code = raw.startsWith("MT:") ? raw : raw.replace(/[\s-]/g, "");
    const instanceName = body.string("instanceName") ?? "";
    if (code === "" || instanceName === "") throw new HttpError(400, "setup code and selected device are required");
    if (!code.startsWith("MT:") && !/^(?:\d{11}|\d{21})$/.test(code)) {
      throw new HttpError(400, "use an 11- or 21-digit Matter setup code or an MT: QR payload");
    }
    try {
      const node = await this.#matterCall(() =>
        this.matter.register(code, instanceName, withTimeout(signal, pairingTimeoutMs)),
      );
      writeJSON(res, 201, { node });
    } catch (err) {
      if (err instanceof HttpError) {
        throw new HttpError(err.status, err.message.replaceAll(code, "[redacted]").replaceAll(raw, "[redacted]"));
      }
      throw new HttpError(500, "Matter registration failed. Refresh the inventory before trying again.");
    }
  }

  async #matterRename({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const raw = params[0] ?? "";
    const nodeId = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(nodeId)) throw new HttpError(400, "invalid Matter node ID");
    const name = ((await readBody(req)).only("name").string("name") ?? "").trim();
    if (name.length < 1 || name.length > 80) throw new HttpError(400, "name must contain 1 to 80 characters");
    const node = await this.#matterCall(async () => {
      if (!this.matter.nodes().some((candidate) => candidate.nodeId === nodeId))
        throw new HttpError(404, "Matter node not found");
      return this.matter.rename(nodeId, name);
    });
    writeJSON(res, 200, { node });
  }

  async #matterGroup({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    if (this.layoutPath === null) throw new HttpError(503, "group editing is unavailable");
    const raw = params[0] ?? "";
    const nodeId = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(nodeId)) throw new HttpError(400, "invalid Matter node ID");
    const groupId = (await readBody(req)).only("groupId").required("groupId").string("groupId");
    if (groupId !== null && !this.hub.list().some((target) => target.kind === "room" && target.id === groupId)) {
      throw new HttpError(400, "selected group does not exist");
    }
    const node = await this.#matterCall(() => {
      const value = this.matter.nodes().find((candidate) => candidate.nodeId === nodeId);
      if (!value) throw new HttpError(404, "Matter node not found");
      return Promise.resolve(value);
    });
    const path = this.layoutPath;
    if (groupId !== null && !node.lightEndpoints.length)
      throw new HttpError(400, "this device has no light or plug endpoints");
    const change = this.#groupChange.then(async () => {
      const config = await assignMatterGroup(path, node, groupId);
      this.hub.reload(config);
    });
    this.#groupChange = change.catch(() => {});
    try {
      await change;
    } catch (err) {
      this.log.warn("matter group assignment failed", { nodeId, err });
      throw new HttpError(409, "Group could not be saved. Refresh and try again.");
    }
    writeJSON(res, 200, {
      node: { nodeId, groups: this.hub.groupsForMatter(nodeId), groupIds: this.hub.directGroupsForMatter(nodeId) },
    });
  }

  async #matterRemove({ res, params, signal }: RequestContext): Promise<void> {
    const raw = params[0] ?? "";
    const id = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(id)) {
      throw new HttpError(400, "nodeId must be a number");
    }
    await this.#matterCall(() => this.matter.removeNode(id, withTimeout(signal, commandTimeoutMs)));
    this.organization?.removeDevice(`matter:${id}`);
    writeJSON(res, 200, { ok: true });
  }

  async #matterCommission({ req, res, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("code", "networkOnly");
    const code = body.string("code") ?? "";
    if (code === "") {
      throw new HttpError(400, "code is required");
    }
    const networkOnly = body.bool("networkOnly") ?? false;
    const node = await this.#matterCall(() =>
      this.matter.commission(code, networkOnly, withTimeout(signal, pairingTimeoutMs)),
    );
    writeJSON(res, 200, { node });
  }

  async #matterWiFi({ req, res }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("ssid", "password");
    const ssid = body.string("ssid") ?? "";
    if (ssid === "") {
      throw new HttpError(400, "ssid is required");
    }
    await this.#matterCall(() => this.matter.setWiFiCredentials(ssid, body.string("password") ?? ""));
    writeJSON(res, 200, { ok: true });
  }

  async #matterThread({ req, res }: RequestContext): Promise<void> {
    const dataset = (await readBody(req)).only("dataset").string("dataset") ?? "";
    if (dataset === "") {
      throw new HttpError(400, "dataset is required");
    }
    await this.#matterCall(() => this.matter.setThreadDataset(dataset));
    writeJSON(res, 200, { ok: true });
  }

  async #hubCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof NotFoundError) throw new HttpError(404, err.message);
      if (err instanceof InvalidCommandError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  async #matterCall<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.matter.ready) {
      throw new HttpError(503, new MatterNotReadyError().message);
    }
    try {
      return await fn();
    } catch (err) {
      if (err instanceof MatterNotReadyError) throw new HttpError(503, err.message);
      if (err instanceof MatterError) throw new HttpError(502, err.message);
      if (err instanceof DOMException) throw new HttpError(504, err.message);
      throw err;
    }
  }
}

function requireSameOrigin(req: IncomingMessage): void {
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
function decodeParam(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    throw new HttpError(400, "malformed path");
  }
}

/** The request's signal, also aborted after ms. */
function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

function requestToken(req: IncomingMessage): string {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : (cookies(req).get(authCookie) ?? "");
}

/**
 * Sets the session cookie. It is Secure only over HTTPS (directly or through
 * the tunnel): on the home network the hub is often plain HTTP, and a Secure
 * cookie would never be sent back.
 */
function signIn(req: IncomingMessage, res: ServerResponse, token: string): void {
  res.setHeader("Set-Cookie", cookie(token, sessionLifetimeMs / 1000, isHTTPS(req)));
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${authCookie}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function cookies(req: IncomingMessage): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) {
      out.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }
  return out;
}

/** Reads a bounded JSON object body. */
async function readBody(req: IncomingMessage): Promise<Fields> {
  return new Fields(parseJson((await requestBody(req, maxBodyBytes)).toString("utf8")), "body");
}

function writeJSON(res: ServerResponse, status: number, v: unknown): void {
  if (res.headersSent) {
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(v) + "\n");
}

/** The server's IPv4 addresses other than loopback, with the interface each belongs to. */
function ipv4Addresses(): { interface: string; address: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter((entry) => entry.family === "IPv4" && !entry.internal)
      .map((entry) => ({ interface: name, address: entry.address })),
  );
}

function writeError(res: ServerResponse, status: number, msg: string): void {
  writeJSON(res, status, { error: msg });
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
