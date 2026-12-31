import { expectedCreation } from "../access/selection.js";
import { sameAccount, isScope, passwordLength, scopes, type Accounts, type Grant } from "../accounts.js";
import { nodeQuery, type Federation } from "../federation.js";
import { readBody, HttpError } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { Fields } from "../json.js";
import type { Log } from "../log.js";
import { pages } from "../web.js";

type Homes = Pick<Federation, "available" | "validateGrants" | "assignedByAccount" | "config">;

function grant(raw: unknown): Grant {
  const entry = new Fields(raw, "grant").exact("node", "scopes");
  const items = entry.value("scopes");
  if (!Array.isArray(items)) throw new HttpError(400, "scopes must be a list");
  const selected = items.map((item: unknown) => {
    if (!isScope(item)) throw new HttpError(400, "unknown scope " + JSON.stringify(item));
    return item;
  });
  return { node: entry.string("node") ?? "", scopes: [...new Set(selected)] };
}

function destinations(homes: Homes, grants: Grant[]) {
  const available = homes.available(grants);
  return pages.flatMap(({ path, name, access }) =>
    available.flatMap((home) => {
      const allowed = access.scopes.filter((scope) => home.scopes.includes(scope));
      if (!allowed.length) return [];
      if (allowed.some((scope) => homes.assignedByAccount(scope))) return [{ href: path, name }];
      const query = new URLSearchParams({ [nodeQuery]: home.id });
      return [{ href: path + "?" + query.toString(), name: name + " · " + home.name }];
    }),
  );
}

export class AccountRoutes {
  constructor(
    private readonly accounts: Accounts,
    private readonly federation: Homes,
    private readonly log: Log,
  ) {}
  async #grants({ req }: RequestContext) {
    const values = (await readBody(req)).exact("grants").value("grants");
    if (!Array.isArray(values)) throw new HttpError(400, "grants must be a list");
    const grants = values.map(grant);
    this.federation.validateGrants(grants);
    return grants;
  }
  register(router: Router) {
    const signup = router.json(Entry.Public);
    signup.post("/api/invites/check", async ({ req }) => {
      const body = (await readBody(req)).only("token");
      const { expiresAt } = this.accounts.openInvite(body.string("token") ?? "");
      return { expiresAt, passwordLength };
    });
    signup.post(
      "/api/join",
      async ({ req }) => {
        const fields = (await readBody(req)).only("token", "username", "password");
        const token = fields.string("token") ?? "";
        const username = fields.string("username") ?? "";
        const password = fields.string("password") ?? "";
        const account = await this.accounts.join(token, username, password);
        this.log.info("account created", { username: account.username });
        return { account, destinations: destinations(this.federation, account.grants) };
      },
      201,
    );
    this.#invitations(router);
    this.#directory(router);
  }

  #invitations(router: Router) {
    const routes = router.json(Entry.Owner, "/api/invites");
    const links = this.accounts;
    routes.get("", () => ({ invites: links.invites() }));
    routes.post("", async (request) => links.createInvite(await this.#grants(request)), 201);
    routes.get("/{id}", ({ params: [id = ""] }) => {
      const invite = links.invite(id);
      const joined = invite.account;
      const current = joined ? links.account(joined.username) : null;
      const account = sameAccount(joined, current) ? current : null;
      return { invite, account, activity: links.inviteActivity(id) };
    });
    routes.patch("/{id}", async ({ req, params: [id = ""] }) => {
      const fields = (await readBody(req)).exact("expiresAt");
      const expiration = fields.int("expiresAt");
      if (expiration === null) throw new HttpError(400, "expiresAt must be a whole-number timestamp");
      return { invite: links.setInviteExpiration(id, expiration) };
    });
    routes.put("/{id}/grants", async (request) => {
      const grants = await this.#grants(request);
      return { invite: links.setInviteGrants(request.params[0] ?? "", grants) };
    });
    routes.delete("/{id}", ({ params: [id = ""] }) => {
      links.revokeInvite(id);
      return { ok: true };
    });
  }
  #directory(router: Router) {
    const routes = router.json(Entry.Owner, "/api/accounts");
    routes.get("", () => ({
      accounts: this.accounts.accounts(),
      invites: this.accounts.invites(),
      scopes,
      nodes: this.federation.available(null),
      routing: this.federation.config.routing,
    }));
    routes.put("/{username}/grants", async (request) => {
      const grants = await this.#grants(request);
      const expected = expectedCreation(request.req.headers["if-match"]);
      const account = this.accounts.setGrants(request.params[0] ?? "", grants, expected);
      this.log.info("account grants changed", { username: account.username, grants: account.grants });
      return { account };
    });
    routes.delete("/{username}", ({ req, params: [username = ""] }) => {
      const expected = expectedCreation(req.headers["if-match"]);
      this.accounts.deleteAccount(username, expected);
      this.log.info("account deleted", { username });
      return { ok: true };
    });
  }
}
