import { type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { sessionLifetimeMs, type Accounts } from "../accounts.js";
import { type Federation, nodeQuery } from "../federation.js";
import { type Log } from "../log.js";
import { clientIP, isHTTPS, LoginLimiter } from "../limiter.js";

import { SessionPrincipal } from "./principal.js";

const authCookie = "hub_auth";
export function ownerPasswordTag(password: string): string {
  return createHmac("sha256", password).update("jomaa-home-hub owner password v1").digest("hex");
}

function matchesPassword(password: string, tag: string) {
  return timingSafeEqual(Buffer.from(ownerPasswordTag(password), "hex"), Buffer.from(tag, "hex"));
}

export class Sessions {
  readonly #passwordTag: string;
  readonly #ownerLimiter = new LoginLimiter();
  readonly #accountLimiter = new LoginLimiter();
  constructor(
    private readonly accounts: Accounts,
    private readonly log: Log,
    private readonly federation: Federation,
    password: string,
  ) {
    this.#passwordTag = ownerPasswordTag(password);
  }

  register(router: Router) {
    const publicRoutes = router.json(Entry.Public);
    const session = router.json(Entry.Session);
    publicRoutes.post("/api/login", (ctx) => this.#login(ctx));
    publicRoutes.post("/api/logout", ({ req, res }) => {
      this.#replaceSession(req, res, "");
      return { ok: true };
    });
    session.get("/api/nodes", (ctx) => {
      const { owner, grants } = identity(ctx);
      return { owner, nodes: this.federation.available(grants), routing: this.federation.config.routing };
    });
    session.get("/api/session", (ctx) => {
      const { owner, username, grants } = identity(ctx);
      const home = ctx.url.searchParams.get(nodeQuery);
      const nodes = this.federation.available(grants).filter((node) => home === null || node.id === home);
      if (home !== null && !nodes.length) throw new HttpError(403, "Node access refused");
      return { owner, username, scopes: [...new Set(nodes.flatMap((node) => node.scopes))] };
    });
  }
  async #login({ req, res }: RequestContext) {
    const body = (await readBody(req)).only("username", "password");
    const username = body.string("username");
    const password = body.string("password") ?? "";
    const client = clientIP(req);
    const limiter = username === null ? this.#ownerLimiter : this.#accountLimiter;
    const attempt = reserve(limiter, client, res, "too many failed sign-ins; try again later");
    let token: string | null = null;
    if (username === null) {
      if (matchesPassword(password, this.#passwordTag)) token = this.accounts.createOwnerSession(this.#passwordTag);
    } else {
      const account = await this.accounts.verify(username, password);
      if (account) token = this.accounts.createSession(account.username);
    }
    attempt.finish(token !== null);
    if (token === null) {
      this.log.warn("failed sign-in", { client, account: username !== null });
      throw new HttpError(401, username === null ? "wrong password" : "wrong username or password");
    }
    this.#replaceSession(req, res, token);
    return { token };
  }
  #replaceSession(req: IncomingMessage, res: ServerResponse, value: string) {
    const previous = requestToken(req);
    if (previous) this.accounts.endSession(previous);
    const duration = value ? sessionLifetimeMs / 1000 : 0;
    const attributes = [authCookie + "=" + value, "Path=/", "Max-Age=" + String(duration), "HttpOnly", "SameSite=Lax"];
    if (isHTTPS(req)) attributes.push("Secure");
    res.setHeader("Set-Cookie", attributes.join("; "));
  }
  principal(req: IncomingMessage): SessionPrincipal | null {
    const token = requestToken(req);
    if (token === "") return null;
    if (this.accounts.isOwnerSession(token, this.#passwordTag)) return SessionPrincipal.owner();
    const account = this.accounts.session(token);
    if (!account) return null;
    const grants = this.federation.available(account.grants);
    return SessionPrincipal.member(
      account,
      grants.flatMap((node) => node.scopes),
    );
  }

  confirmOwner(req: IncomingMessage, res: ServerResponse, password: string): void {
    const client = clientIP(req);
    const attempt = reserve(this.#ownerLimiter, client, res, "too many wrong passwords; try again later");
    const passed = matchesPassword(password, this.#passwordTag);
    attempt.finish(passed);
    if (!passed) {
      this.log.warn("wrong hub password on the Secrets page", { client });
      throw new HttpError(403, "wrong password");
    }
  }
}
function identity({ principal }: RequestContext) {
  if (!principal?.session) throw new HttpError(401, "sign in first");
  return principal.session;
}
function reserve(limiter: LoginLimiter, client: string, res: ServerResponse, denied: string) {
  const attempt = limiter.begin(client);
  if (attempt.ok) return attempt;
  res.setHeader("Retry-After", String(1 + Math.floor(attempt.waitMs / 1000)));
  throw new HttpError(429, denied);
}

function requestToken({ headers }: IncomingMessage): string {
  const bearer = "Bearer ";
  if (headers.authorization?.startsWith(bearer)) return headers.authorization.slice(bearer.length);
  const entries = headers.cookie?.split(";") ?? [];
  for (const pair of entries.reverse()) {
    const equals = pair.indexOf("=");
    if (equals > 0 && pair.slice(0, equals).trim() === authCookie) return pair.slice(equals + 1).trim();
  }
  return "";
}
