// Sign-in, invites, and account management.
import type { IncomingMessage, ServerResponse } from "node:http";
import { isScope, scopes } from "./accounts.js";
import { clientIP, isHTTPS, LoginLimiter } from "./limiter.js";
import type { Log } from "./log.js";
import {
  HttpError,
  readBody,
  requireSameOrigin,
  route,
  writeJSON,
  type FeatureModule,
  type RequestContext,
  type Route,
} from "./http.js";
import { authCookie, type UserService } from "./users.js";
import type { AccountOnboarding } from "./onboarding.js";
import { MemberPrincipal, DelegatedPrincipal } from "./principal.js";
import { type Federation, nodeQuery } from "./federation.js";
import { Fields } from "./json.js";
import { type Grant } from "./accounts.js";
import { pages } from "./web.js";

export class UsersModule implements FeatureModule {
  /** Counts failed account sign-ins; owner sign-ins count on ownerLimiter, which the Secrets page shares. */
  readonly #accountLimiter = new LoginLimiter();

  constructor(
    private readonly users: UserService,
    private readonly onboarding: AccountOnboarding,
    private readonly ownerLimiter: LoginLimiter,
    private readonly log: Log,
    private readonly federation: Federation,
  ) {}

  /** Routes that need no session. */
  publicRoutes(): Route[] {
    return [
      route("POST", "/api/login", null, (ctx) => this.#login(ctx)),
      route("POST", "/api/logout", null, (ctx) => this.#logout(ctx)),
      route("POST", "/api/invites/check", null, (ctx) => this.#inviteCheck(ctx)),
      route("POST", "/api/join", null, (ctx) => this.#join(ctx)),
    ];
  }

  routes(): Route[] {
    return [
      route("GET", "/api/session", "session", (ctx) => this.#session(ctx)),
      route("GET", "/api/nodes", null, (ctx) => this.#nodes(ctx)),
      route("GET", "/api/invites", "owner", (ctx) => this.#inviteList(ctx)),
      route("POST", "/api/invites", "owner", (ctx) => this.#inviteCreate(ctx)),
      route("GET", "/api/invites/{id}", "owner", (ctx) => this.#inviteDetail(ctx)),
      route("PATCH", "/api/invites/{id}", "owner", (ctx) => this.#inviteExpiration(ctx)),
      route("PUT", "/api/invites/{id}/grants", "owner", (ctx) => this.#inviteGrants(ctx)),
      route("DELETE", "/api/invites/{id}", "owner", (ctx) => this.#inviteRevoke(ctx)),
      route("GET", "/api/accounts", "owner", (ctx) => this.#accountList(ctx)),
      route("PUT", "/api/accounts/{username}/grants", "owner", (ctx) => this.#accountGrants(ctx)),
      route("DELETE", "/api/accounts/{username}", "owner", (ctx) => this.#accountDelete(ctx)),
    ];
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
    const limiter = username === null ? this.ownerLimiter : this.#accountLimiter;
    const attempt = limiter.begin(client);
    if (!attempt.ok) {
      res.setHeader("Retry-After", String(Math.trunc(attempt.waitMs / 1000) + 1));
      throw new HttpError(429, "too many failed sign-ins; try again later");
    }
    const token =
      username === null ? this.users.ownerSignIn(password) : await this.users.accountSignIn(username, password);
    attempt.finish(token !== null);
    if (token === null) {
      this.log.warn("failed sign-in", { client, account: username !== null });
      throw new HttpError(401, username === null ? "wrong password" : "wrong username or password");
    }
    this.users.endSession(req);
    signIn(req, res, token, this.users.accounts.sessionLifetimeMs);
    writeJSON(res, 200, { token });
  }

  async #logout({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    this.users.endSession(req);
    res.setHeader("Set-Cookie", cookie("", 0, isHTTPS(req)));
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  #session({ req, res, principal }: RequestContext): Promise<void> {
    if (principal === null || principal instanceof DelegatedPrincipal) throw new HttpError(401, "sign in first");
    const granted = this.federation.available(principal instanceof MemberPrincipal ? principal.account.grants : null);
    const requested = new URL(req.url ?? "/", "http://hub").searchParams.get(nodeQuery);
    if (requested !== null && !granted.some((node) => node.id === requested))
      throw new HttpError(403, "Node access refused");
    const effective = [
      ...new Set(granted.filter((node) => requested === null || node.id === requested).flatMap((node) => node.scopes)),
    ];
    writeJSON(
      res,
      200,
      !(principal instanceof MemberPrincipal)
        ? { owner: true, username: null, scopes: effective }
        : { owner: false, username: principal.account.username, scopes: effective },
    );
    return Promise.resolve();
  }

  #nodes({ res, principal }: RequestContext): Promise<void> {
    if (principal === null || principal instanceof DelegatedPrincipal) throw new HttpError(401, "sign in first");
    writeJSON(res, 200, {
      owner: !(principal instanceof MemberPrincipal),
      nodes: this.federation.available(principal instanceof MemberPrincipal ? principal.account.grants : null),
      routing: this.federation.config.routing,
    });
    return Promise.resolve();
  }

  async #inviteCheck({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const token = (await readBody(req)).only("token").string("token") ?? "";
    writeJSON(res, 200, {
      expiresAt: this.users.accounts.openInvite(token).expiresAt,
      passwordLength: this.users.accounts.passwordLength,
    });
  }

  /** Creates an account from an invite; the caller's session is unchanged. */
  async #join({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const body = (await readBody(req)).only("token", "username", "password");
    const account = await this.onboarding.advance(body.string("username") ?? "", {
      type: "join",
      token: body.string("token") ?? "",
      password: body.string("password") ?? "",
    });
    if (!account) throw new HttpError(500, "Account creation failed");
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
    writeJSON(res, 200, { invites: this.users.accounts.invites() });
    return Promise.resolve();
  }

  async #inviteDetail({ res, params }: RequestContext): Promise<void> {
    const id = params[0] ?? "";
    const invite = this.users.accounts.invite(id);
    const candidate = invite.account ? this.users.accounts.account(invite.account.username) : null;
    const account = candidate?.createdAt === invite.account?.createdAt ? candidate : null;
    writeJSON(res, 200, { invite, account, activity: this.users.accounts.inviteActivity(id) });
    return Promise.resolve();
  }

  async #inviteExpiration({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const expiresAt = (await readBody(req)).only("expiresAt").required("expiresAt").int("expiresAt");
    if (expiresAt === null) throw new HttpError(400, "expiresAt must be a whole-number timestamp");
    writeJSON(res, 200, { invite: this.users.accounts.setInviteExpiration(params[0] ?? "", expiresAt) });
  }

  async #inviteGrants({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const grants = this.#readGrants((await readBody(req)).only("grants").required("grants"));
    writeJSON(res, 200, { invite: this.users.accounts.setInviteGrants(params[0] ?? "", grants) });
  }

  /** Returns the invite's token once; the page turns it into a share link. */
  async #inviteCreate({ req, res }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const grants = this.#readGrants((await readBody(req)).only("grants"));
    writeJSON(res, 201, this.users.accounts.createInvite(grants));
  }

  async #inviteRevoke({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    this.users.accounts.revokeInvite(params[0] ?? "");
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }

  async #accountList({ res }: RequestContext): Promise<void> {
    writeJSON(res, 200, {
      accounts: this.users.accounts.accounts(),
      invites: this.users.accounts.invites(),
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
    const account = await this.onboarding.advance(params[0] ?? "", { type: "set-grants", grants });
    if (!account) throw new HttpError(404, "Account not found");
    this.log.info("account grants changed", { username: account.username, grants: account.grants });
    writeJSON(res, 200, { account });
  }

  async #accountDelete({ req, res, params }: RequestContext): Promise<void> {
    requireSameOrigin(req);
    const username = params[0] ?? "";
    await this.onboarding.advance(username, { type: "delete" });
    this.log.info("account deleted", { username });
    writeJSON(res, 200, { ok: true });
    return Promise.resolve();
  }
}
function signIn(req: IncomingMessage, res: ServerResponse, token: string, lifetimeMs: number): void {
  res.setHeader("Set-Cookie", cookie(token, lifetimeMs / 1000, isHTTPS(req)));
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${authCookie}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
