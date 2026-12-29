import { expectedCreation } from "../access/selection.js";
import { HttpError, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { sameAccount, isScope, scopes, passwordLength, type Grant, type Accounts } from "../accounts.js";
import { Fields } from "../json.js";
import { type Federation, nodeQuery } from "../federation.js";
import { type Log } from "../log.js";
import { pages } from "../web.js";

export class AccountRoutes {
  constructor(
    private readonly accounts: Accounts,
    private readonly federation: Pick<Federation, "available" | "validateGrants" | "assignedByAccount" | "config">,
    private readonly log: Log,
  ) {}

  register(router: Router) {
    const people = this.accounts;
    const invites = router.json(Entry.Owner, "/api/invites");
    const accounts = router.json(Entry.Owner, "/api/accounts");
    const signup = router.json(Entry.Public);
    signup.post("/api/invites/check", async ({ req }) => {
      const token = (await readBody(req)).only("token").string("token") ?? "";
      return { expiresAt: people.openInvite(token).expiresAt, passwordLength };
    });
    signup.post("/api/join", (context) => this.#join(context), 201);
    invites.get("", () => ({ invites: people.invites() }));
    invites.get("/{id}", ({ params: [id = ""] }) => {
      const invite = people.invite(id);
      const candidate = invite.account && people.account(invite.account.username);
      const account = sameAccount(invite.account, candidate) ? candidate : null;
      return { invite, account, activity: people.inviteActivity(id) };
    });
    invites.post("", async (context) => people.createInvite(await this.#grants(context)), 201);
    invites.patch("/{id}", async ({ req, params: [id = ""] }) => {
      const expiresAt = (await readBody(req)).exact("expiresAt").int("expiresAt");
      if (expiresAt === null) throw new HttpError(400, "expiresAt must be a whole-number timestamp");
      return { invite: people.setInviteExpiration(id, expiresAt) };
    });
    invites.put("/{id}/grants", async (context) => ({
      invite: people.setInviteGrants(context.params[0] ?? "", await this.#grants(context)),
    }));
    invites.delete("/{id}", ({ params: [id = ""] }) => {
      people.revokeInvite(id);
      return { ok: true };
    });
    accounts.get("", () => ({
      accounts: people.accounts(),
      invites: people.invites(),
      scopes,
      nodes: this.federation.available(null),
      routing: this.federation.config.routing,
    }));
    accounts.put("/{username}/grants", async (context) => {
      const grants = await this.#grants(context);
      const account = people.setGrants(
        context.params[0] ?? "",
        grants,
        expectedCreation(context.req.headers["if-match"]),
      );
      this.log.info("account grants changed", { username: account.username, grants: account.grants });
      return { account };
    });
    accounts.delete("/{username}", ({ req, params: [username = ""] }) => {
      people.deleteAccount(username, expectedCreation(req.headers["if-match"]));
      this.log.info("account deleted", { username });
      return { ok: true };
    });
  }

  async #join({ req }: RequestContext) {
    const body = (await readBody(req)).only("token", "username", "password");
    const account = await this.accounts.join(
      body.string("token") ?? "",
      body.string("username") ?? "",
      body.string("password") ?? "",
    );
    this.log.info("account created", { username: account.username });
    const nodes = this.federation.available(account.grants);
    const destinations = [];
    for (const page of pages) {
      for (const node of nodes) {
        const granted = page.access.scopes.filter((scope) => node.scopes.includes(scope));
        if (!granted.length) continue;
        if (granted.some((scope) => this.federation.assignedByAccount(scope))) {
          destinations.push({ href: page.path, name: page.name });
        } else {
          const query = new URLSearchParams({ [nodeQuery]: node.id });
          destinations.push({ href: page.path + "?" + query.toString(), name: page.name + " · " + node.name });
        }
      }
    }
    return { account, destinations };
  }

  async #grants({ req }: RequestContext) {
    const body = (await readBody(req)).exact("grants");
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
