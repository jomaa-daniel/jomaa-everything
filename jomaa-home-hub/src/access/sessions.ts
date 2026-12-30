import type { IncomingMessage, ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { sessionLifetimeMs, type Accounts } from "../accounts.js";
import { requestedNode, type Federation } from "../federation.js";
import { HttpError, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { LoginLimiter, clientIP, isHTTPS } from "../limiter.js";
import type { Log } from "../log.js";
import { SessionPrincipal } from "./principal.js";

const cookie = "hub_auth";
const bearer = "Bearer ";
export function ownerPasswordTag(password: string): string {
  return createHmac("sha256", password).update("jomaa-home-hub owner password v1").digest("hex");
}

function tokenOf(request: IncomingMessage) {
  const { authorization, cookie: header } = request.headers;
  if (authorization?.startsWith(bearer)) return authorization.slice(bearer.length);
  let token = "";
  for (const pair of header?.split(";") ?? []) {
    const separator = pair.indexOf("=");
    if (separator > 0 && pair.slice(0, separator).trim() === cookie) token = pair.slice(separator + 1).trim();
  }
  return token;
}

function identity(context: RequestContext) {
  const session = context.principal?.session;
  if (!session) throw new HttpError(401, "sign in first");
  return session;
}

function attempt(limiter: LoginLimiter, address: string, response: ServerResponse, refusal: string) {
  const admission = limiter.begin(address);
  if (admission.ok) return admission.finish;
  const seconds = Math.floor(admission.waitMs / 1000) + 1;
  response.setHeader("Retry-After", String(seconds));
  throw new HttpError(429, refusal);
}

export class Sessions {
  readonly #owner = new LoginLimiter();
  readonly #members = new LoginLimiter();
  readonly #tag: string;
  constructor(
    private readonly accounts: Accounts,
    private readonly log: Log,
    private readonly federation: Federation,
    password: string,
  ) {
    this.#tag = ownerPasswordTag(password);
  }
  #matches(password: string) {
    const supplied = Buffer.from(ownerPasswordTag(password), "hex");
    return timingSafeEqual(supplied, Buffer.from(this.#tag, "hex"));
  }
  #replace({ req, res }: RequestContext, token: string) {
    const previous = tokenOf(req);
    if (previous) this.accounts.endSession(previous);
    const seconds = token ? sessionLifetimeMs / 1000 : 0;
    const secure = isHTTPS(req) ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${cookie}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`);
  }
  principal(req: IncomingMessage): SessionPrincipal | null {
    const token = tokenOf(req);
    if (!token) return null;
    if (this.accounts.isOwnerSession(token, this.#tag)) return SessionPrincipal.owner();
    const member = this.accounts.session(token);
    return member ? SessionPrincipal.member(member, this.federation) : null;
  }
  confirmOwner(req: IncomingMessage, res: ServerResponse, password: string): void {
    const client = clientIP(req);
    const finish = attempt(this.#owner, client, res, "too many wrong passwords; try again later");
    const accepted = this.#matches(password);
    finish(accepted);
    if (accepted) return;
    this.log.warn("wrong hub password on the Secrets page", { client });
    throw new HttpError(403, "wrong password");
  }
  async #login(context: RequestContext) {
    const { req, res } = context;
    const fields = (await readBody(req)).only("username", "password");
    const username = fields.string("username");
    const password = fields.string("password") ?? "";
    const client = clientIP(req);
    const owner = username === null;
    const limiter = owner ? this.#owner : this.#members;
    const finish = attempt(limiter, client, res, "too many failed sign-ins; try again later");
    let token: string | undefined;
    if (owner) {
      if (this.#matches(password)) token = this.accounts.createOwnerSession(this.#tag);
    } else {
      const account = await this.accounts.verify(username, password);
      if (account) token = this.accounts.createSession(account.username);
    }
    finish(token !== undefined);
    if (token === undefined) {
      this.log.warn("failed sign-in", { client, account: !owner });
      throw new HttpError(401, owner ? "wrong password" : "wrong username or password");
    }
    this.#replace(context, token);
    return { token };
  }
  register(router: Router) {
    const auth = router.json(Entry.Public);
    auth.post("/api/login", (context) => this.#login(context));
    auth.post("/api/logout", (context) => {
      this.#replace(context, "");
      return { ok: true };
    });
    const signedIn = router.json(Entry.Session);
    signedIn.get("/api/nodes", (context) => {
      const { owner, grants } = identity(context);
      const nodes = this.federation.available(grants);
      return { owner, nodes, routing: this.federation.config.routing };
    });
    signedIn.get("/api/session", (context) => {
      const { owner, username, grants } = identity(context);
      const selected = requestedNode(context.url);
      const available = this.federation.available(grants);

      const matching = selected === null ? available : available.filter((home) => home.id === selected);
      if (selected !== null && !matching.length) throw new HttpError(403, "Node access refused");
      const scopes = new Set(matching.flatMap((home) => home.scopes));
      return { owner, username, scopes: [...scopes] };
    });
  }
}
