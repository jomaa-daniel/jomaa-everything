import { HttpError, writeJSON, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { isScope, scopes, passwordLength, type Grant, type Accounts } from "../accounts.js";
import { Fields } from "../json.js";
import { type Federation, nodeQuery } from "../federation.js";
import { type Log } from "../log.js";
import { pages } from "../web.js";

export class AccountRoutes {
  constructor(
    private readonly accounts: Accounts,
    private readonly federation: Federation,
    private readonly log: Log,
  ) {}

  register(routes: Router) {
    routes.post("/api/invites/check", Entry.Public, (context) => this.#inviteCheck(context));
    routes.post("/api/join", Entry.Public, (context) => this.#join(context));
    routes.get("/api/invites", Entry.Owner, (context) => {
      this.#inviteList(context);
    });
    routes.get("/api/invites/{id}", Entry.Owner, (context) => {
      this.#inviteDetail(context);
    });
    routes.patch("/api/invites/{id}", Entry.Owner, (context) => this.#inviteExpiration(context));
    routes.put("/api/invites/{id}/grants", Entry.Owner, (context) => this.#inviteGrants(context));
    routes.post("/api/invites", Entry.Owner, (context) => this.#inviteCreate(context));
    routes.delete("/api/invites/{id}", Entry.Owner, (context) => {
      this.#inviteRevoke(context);
    });
    routes.get("/api/accounts", Entry.Owner, (context) => {
      this.#accountList(context);
    });
    routes.put("/api/accounts/{username}/grants", Entry.Owner, (context) => this.#accountGrants(context));
    routes.delete("/api/accounts/{username}", Entry.Owner, (context) => {
      this.#accountDelete(context);
    });
  }

  async #inviteCheck({ req, res }: RequestContext): Promise<void> {
    const token = (await readBody(req)).only("token").string("token") ?? "";
    writeJSON(res, 200, { expiresAt: this.accounts.openInvite(token).expiresAt, passwordLength });
  }

  async #join({ req, res }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("token", "username", "password");
    const account = await this.accounts.join(
      body.string("token") ?? "",
      body.string("username") ?? "",
      body.string("password") ?? "",
    );
    this.log.info("account created", { username: account.username });
    const nodes = this.federation.available(account.grants);
    const destinations = pages.flatMap((page) => {
      const required = page.access.scopes;
      return nodes
        .filter((node) => required.some((scope) => node.scopes.includes(scope)))
        .map((node) => {
          const bound = required.some(
            (scope) => node.scopes.includes(scope) && this.federation.assignedByAccount(scope),
          );
          return {
            href: bound ? page.path : `${page.path}?${new URLSearchParams({ [nodeQuery]: node.id }).toString()}`,
            name: bound ? page.name : `${page.name} · ${node.name}`,
          };
        });
    });
    writeJSON(res, 201, { account, destinations });
  }

  #inviteList({ res }: RequestContext): void {
    writeJSON(res, 200, { invites: this.accounts.invites() });
  }

  #inviteDetail({ res, params }: RequestContext): void {
    const id = params[0] ?? "";
    const invite = this.accounts.invite(id);
    const candidate = invite.account ? this.accounts.account(invite.account.username) : null;
    const account = candidate?.createdAt === invite.account?.createdAt ? candidate : null;
    writeJSON(res, 200, { invite, account, activity: this.accounts.inviteActivity(id) });
  }

  async #inviteExpiration({ req, res, params }: RequestContext): Promise<void> {
    const expiresAt = (await readBody(req)).only("expiresAt").required("expiresAt").int("expiresAt");
    if (expiresAt === null) throw new HttpError(400, "expiresAt must be a whole-number timestamp");
    writeJSON(res, 200, { invite: this.accounts.setInviteExpiration(params[0] ?? "", expiresAt) });
  }

  async #inviteGrants({ req, res, params }: RequestContext): Promise<void> {
    const grants = this.#readGrants((await readBody(req)).only("grants").required("grants"));
    writeJSON(res, 200, { invite: this.accounts.setInviteGrants(params[0] ?? "", grants) });
  }

  async #inviteCreate({ req, res }: RequestContext): Promise<void> {
    const grants = this.#readGrants((await readBody(req)).only("grants"));
    writeJSON(res, 201, this.accounts.createInvite(grants));
  }

  #inviteRevoke({ res, params }: RequestContext): void {
    this.accounts.revokeInvite(params[0] ?? "");
    writeJSON(res, 200, { ok: true });
  }

  #accountList({ res }: RequestContext): void {
    writeJSON(res, 200, {
      accounts: this.accounts.accounts(),
      invites: this.accounts.invites(),
      scopes,
      nodes: this.federation.available(null),
      routing: this.federation.config.routing,
    });
  }

  async #accountGrants({ req, res, params }: RequestContext): Promise<void> {
    const grants = this.#readGrants((await readBody(req)).only("grants").required("grants"));
    const account = this.accounts.setGrants(params[0] ?? "", grants);
    this.log.info("account grants changed", { username: account.username, grants: account.grants });
    writeJSON(res, 200, { account });
  }

  #accountDelete({ res, params }: RequestContext): void {
    const username = params[0] ?? "";
    this.accounts.deleteAccount(username);
    this.log.info("account deleted", { username });
    writeJSON(res, 200, { ok: true });
  }

  #readGrants(body: Fields): Grant[] {
    const entries = body.value("grants");
    if (!Array.isArray(entries)) throw new HttpError(400, "grants must be a list");
    const grants = entries.map(grantFromRequest);
    this.federation.validateGrants(grants);
    return grants;
  }
}

function grantFromRequest(raw: unknown): Grant {
  const input = new Fields(raw, "grant").exact("node", "scopes");
  const values = input.value("scopes");
  if (!Array.isArray(values)) throw new HttpError(400, "scopes must be a list");
  const permitted = new Set<Grant["scopes"][number]>();
  for (const value of values) {
    if (!isScope(value)) throw new HttpError(400, "unknown scope " + JSON.stringify(value));
    permitted.add(value);
  }
  return { node: input.string("node") ?? "", scopes: [...permitted] };
}
