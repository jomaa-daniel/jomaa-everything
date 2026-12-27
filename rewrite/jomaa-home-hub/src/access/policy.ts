import { isScope, refusal, type Access, type Scope } from "../accounts.js";
import { delegationHeader, nodeQuery, NodeError, type Federation } from "../federation.js";
import { throughTunnel } from "../limiter.js";
import { serveWeb } from "../web.js";
import { HttpError, requireSameOrigin } from "../http/message.js";
import { Capability, decodeParam, Entry, type Router } from "../http/router.js";
import { Delegation, type Principal } from "./principal.js";
import type { Sessions } from "./sessions.js";
import type { IncomingMessage, ServerResponse } from "node:http";

function access(principal: Principal | null, scope: Scope): Access {
  if (!principal) return "signed-out";
  return principal.permits(scope) ? "allowed" : "forbidden";
}

function authorize(principal: Principal | null, requirement: Scope | Entry.Owner) {
  if (!principal) throw new HttpError(401, "sign in first");
  if (requirement === Entry.Owner) {
    if (!principal.session?.owner) throw new HttpError(403, "Only the hub owner can manage accounts and invites");
  } else if (!principal.permits(requirement)) throw new HttpError(403, refusal(requirement));
}

const secretsPrefix = "/api/secrets";
const devicesPrefix = "/api/devices";
const within = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + "/");

export class Dispatch {
  constructor(
    private readonly routes: Router,
    private readonly sessions: Sessions,
    private readonly federation: Federation,
  ) {}

  private liveAccess(req: IncomingMessage, initial: Principal | null, target = this.federation.local): Access {
    const permission = Capability.Devices;
    if (this.federation.local.mode === "node") return access(initial, permission);
    const current = this.sessions.principal(req);
    const allowed = access(current, permission);
    if (allowed !== "allowed") return allowed;
    const grants = current?.session.grants ?? null;
    return this.federation
      .available(grants, permission)
      .some((node) => node.id === target.id && node.scopes.includes(permission))
      ? "allowed"
      : "forbidden";
  }

  async handle(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const url = new URL(req.url ?? "/", "http://hub");
    const path = url.pathname;
    const local = this.federation.local;
    const method = req.method ?? "";
    if (!local.enabled) throw new NodeError(403, "This node is disabled");
    if (within(path, secretsPrefix) && throughTunnel(req))
      throw new HttpError(403, "Secrets are available only from the home network or the tailnet");
    const match = this.routes.match(method, path);
    const operation = match.operation;
    const requires = operation?.requires ?? (within(path, devicesPrefix) ? Capability.Devices : undefined);
    let principal: Principal | null = null;
    const mutation = method !== "GET" && method !== "HEAD";
    if (local.mode === "node") {
      if (this.federation.publicRequest(req)) {
        if (requires !== Entry.Public && requires !== Entry.Reporter) throw new HttpError(404, "not found");
      } else {
        if (!isScope(requires)) throw new NodeError(403, "This node accepts delegated capabilities only");
        await this.federation.authenticate(req, requires);
        principal = new Delegation(requires);
        if (mutation) requireSameOrigin(req);
      }
    } else {
      if (req.headers[delegationHeader] !== undefined)
        throw new NodeError(403, "The gateway does not accept delegated requests");
      if (!operation && serveWeb(req, res)) return;
      if (requires !== Entry.Reporter) principal = this.sessions.principal(req);
      if (isScope(requires)) {
        authorize(principal, requires);
        const choices = url.searchParams.getAll(nodeQuery);
        if (choices.length > 1) throw new HttpError(400, "Select one node");
        const target = this.federation.target(principal?.session?.grants ?? null, requires, choices[0] ?? null);
        if (mutation) requireSameOrigin(req);
        if (target.id !== local.id) {
          const liveCheck = requires === Capability.Devices ? () => this.liveAccess(req, principal, target) : undefined;
          await this.federation.forward(req, res, target, requires, signal, operation?.responseLimit, liveCheck);
          return;
        }
      }
    }
    if (!operation) {
      if (!path.startsWith("/api/")) throw new HttpError(404, "not found");
      if (!principal) throw new HttpError(401, "sign in first");
      if (match.known) throw new HttpError(405, "method not allowed");
      throw new HttpError(404, "not found");
    }
    if (requires === Entry.Session && !principal) throw new HttpError(401, "sign in first");
    if (requires === Entry.Owner) authorize(principal, Entry.Owner);
    if (mutation && !isScope(requires) && requires !== Entry.Reporter) requireSameOrigin(req);
    if (within(path, devicesPrefix)) res.setHeader("Cache-Control", "no-store");
    signal.throwIfAborted();
    await operation.invoke({
      req,
      res,
      signal,
      url,
      principal,
      params: match.params.map(decodeParam),
      currentAccess: () => this.liveAccess(req, principal),
    });
  }
}
