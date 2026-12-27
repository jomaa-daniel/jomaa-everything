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

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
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

  #logout({ req, res }: RequestContext): void {
    this.#endSession(req);
    res.setHeader("Set-Cookie", cookie("", 0, isHTTPS(req)));
    writeJSON(res, 200, { ok: true });
  }

  #endSession(req: IncomingMessage): void {
    const token = requestToken(req);
    if (token !== "") this.accounts.endSession(token);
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
