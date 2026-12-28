import { type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpError, writeJSON, readBody } from "../http/message.js";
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

  register(routes: Router) {
    routes.post("/api/login", Entry.Public, (context) => this.#login(context));
    routes.post("/api/logout", Entry.Public, (context) => {
      this.#logout(context);
    });
    routes.get("/api/session", Entry.Session, (context) => {
      this.#session(context);
    });
    routes.get("/api/nodes", Entry.Session, (context) => {
      this.#nodes(context);
    });
  }

  async #login({ req, res }: RequestContext): Promise<void> {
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
    writeJSON(res, 200, { token });
  }

  #logout({ req, res }: RequestContext): void {
    this.#replaceSession(req, res, "");
    writeJSON(res, 200, { ok: true });
  }
  #replaceSession(req: IncomingMessage, res: ServerResponse, value: string) {
    const previous = requestToken(req);
    if (previous) this.accounts.endSession(previous);
    const duration = value ? sessionLifetimeMs / 1000 : 0;
    const attributes = [authCookie + "=" + value, "Path=/", "Max-Age=" + String(duration), "HttpOnly", "SameSite=Lax"];
    if (isHTTPS(req)) attributes.push("Secure");
    res.setHeader("Set-Cookie", attributes.join("; "));
  }
  #session({ req, res, principal }: RequestContext): void {
    if (!principal?.session) throw new HttpError(401, "sign in first");
    const granted = this.federation.available(principal.session.grants);
    const requested = new URL(req.url ?? "/", "http://hub").searchParams.get(nodeQuery);
    if (requested !== null && !granted.some((node) => node.id === requested))
      throw new HttpError(403, "Node access refused");
    const effective = [
      ...new Set(granted.filter((node) => requested === null || node.id === requested).flatMap((node) => node.scopes)),
    ];
    const { owner, username } = principal.session;
    writeJSON(res, 200, { owner, username, scopes: effective });
  }

  #nodes({ res, principal }: RequestContext): void {
    if (!principal?.session) throw new HttpError(401, "sign in first");
    writeJSON(res, 200, {
      owner: principal.session.owner,
      nodes: this.federation.available(principal.session.grants),
      routing: this.federation.config.routing,
    });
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
