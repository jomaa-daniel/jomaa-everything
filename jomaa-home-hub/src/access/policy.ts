import type { IncomingMessage, ServerResponse } from "node:http";
import { isScope, refusal, type Scope } from "../accounts.js";
import { delegationHeader, requestedNode, NodeError, type Federation } from "../federation.js";
import { HttpError, requireSameOrigin } from "../http/message.js";
import { Capability, Entry, decodeParam, type Requirement, type Router } from "../http/router.js";
import { throughTunnel } from "../limiter.js";
import { NodeMode } from "../nodes.js";
import { guardRequest } from "../request-body.js";
import { serveWeb } from "../web.js";
import type { Sessions } from "./sessions.js";
import type { Principal } from "./principal.js";

const secrets = /^\/api\/secrets(?:\/|$)/;
const devices = /^\/api\/devices(?:\/|$)/;

function permit(principal: Principal | null, rule: Requirement) {
  if (!principal?.session) throw new HttpError(401, "sign in first");
  if (rule === Entry.Owner && !principal.session.owner)
    throw new HttpError(403, "Only the hub owner can manage accounts and invites");
  if (isScope(rule) && !principal.permits(rule)) throw new HttpError(403, refusal(rule));
  return principal.session;
}

export class Dispatch {
  constructor(
    private readonly routes: Router,
    private readonly sessions: Pick<Sessions, "principal">,
    private readonly federation: Federation,
  ) {}
  async #delegated(req: IncomingMessage, url: URL, rule: Requirement | undefined) {
    if (this.federation.publicRequest(req.method ?? "", url.pathname)) {
      if (rule === Entry.Reporter || rule === Entry.Public) return null;
      throw new HttpError(404, "not found");
    }
    if (!isScope(rule)) throw new NodeError(403, "This node accepts delegated capabilities only");
    return this.federation.authenticate(req, rule);
  }
  #session(req: IncomingMessage, rule: Requirement | undefined, signal: AbortSignal, writing: boolean) {
    const principal = rule === Entry.Reporter ? null : this.sessions.principal(req);
    if (rule === Entry.Owner || rule === Entry.Session) {
      permit(principal, rule);
      if (writing)
        guardRequest(req, () => {
          signal.throwIfAborted();
          permit(this.sessions.principal(req), rule);
        });
    }
    return principal;
  }

  #destination(req: IncomingMessage, principal: Principal | null, scope: Scope, url: URL) {
    const { grants } = permit(principal, scope);
    const target = this.federation.target(grants, scope, requestedNode(url));
    const canContinue = () => {
      const actor = this.sessions.principal(req);
      return !!actor && this.federation.permits(actor.session.grants, scope, target);
    };
    return { target, canContinue };
  }
  async handle(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const url = new URL(req.url ?? "/", "http://hub");
    const path = url.pathname,
      method = req.method ?? "";
    const { local } = this.federation;
    if (!local.enabled) throw new NodeError(403, "This node is disabled");
    if (secrets.test(path) && throughTunnel(req))
      throw new HttpError(403, "Secrets are available only from the home network or the tailnet");
    const { operation, known, params } = this.routes.match(method, path);
    const rule = operation?.requires ?? (devices.test(path) ? Capability.Devices : undefined);
    const writing = method !== "GET" && method !== "HEAD" && rule !== Entry.Reporter;
    let principal: Principal | null;
    let canContinue = () => false;
    if (local.mode === NodeMode.Node) {
      const delegation = await this.#delegated(req, url, rule);
      principal = delegation;
      if (delegation && isScope(rule)) canContinue = () => delegation.permits(rule);
    } else {
      if (req.headers[delegationHeader] !== undefined)
        throw new NodeError(403, "The gateway does not accept delegated requests");
      if (!operation && serveWeb(req, res)) return;
      principal = this.#session(req, rule, signal, writing);
      if (isScope(rule)) {
        const destination = this.#destination(req, principal, rule, url);
        const { target } = destination;
        canContinue = destination.canContinue;
        if (writing) {
          requireSameOrigin(req);
          guardRequest(req, () => {
            signal.throwIfAborted();
            if (!canContinue()) throw new HttpError(403, "Access changed. Refresh and try again.");
          });
        }
        if (target.id !== local.id)
          return this.federation.forward(req, res, target, rule, signal, canContinue, operation?.responseLimit);
      }
    }
    if (!operation) throw missing(path, principal, known);
    if (writing && (local.mode === NodeMode.Node || !isScope(rule))) requireSameOrigin(req);
    if (devices.test(path)) res.setHeader("Cache-Control", "no-store");
    signal.throwIfAborted();
    return operation.invoke({ req, res, url, principal, signal, canContinue, params: params.map(decodeParam) });
  }
}

function missing(path: string, principal: Principal | null, known: boolean) {
  if (path.startsWith("/api/")) {
    if (!principal) return new HttpError(401, "sign in first");
    if (known) return new HttpError(405, "method not allowed");
  }
  return new HttpError(404, "not found");
}
