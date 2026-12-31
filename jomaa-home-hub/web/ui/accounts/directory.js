import { sameAccount, canEditInvitation, InviteStatus } from "../../../dist/access/protocol.js";
import { assignedByAccount, grantedScopes } from "../access.js";

const labels = new Map([
  [InviteStatus.Pending, () => "Unused"],
  [InviteStatus.Expired, () => "Expired"],
  [InviteStatus.Revoked, () => "Revoked"],
  [InviteStatus.Used, (account) => (account ? "Account created" : "Account deleted")],
]);

class DirectoryEntry {
  #invitation;
  constructor(invite, account) {
    this.invite = invite;
    this.account = account;
    this.hash = new URLSearchParams(invite ? { invite: invite.id } : { account: account.username }).toString();
  }
  get invite() {
    return this.#invitation;
  }
  set invite(next) {
    const previous = this.#invitation;
    if (previous && previous.id !== next?.id) throw new Error("Invalid invitation identity");
    if (previous?.account && !sameAccount(previous.account, next?.account))
      throw new Error("Invalid invitation account");
    if (next !== null && !labels.has(next?.status)) throw new Error("Invalid invitation state");
    this.#invitation = next;
  }
  get status() {
    return this.invite ? labels.get(this.invite.status)(this.account) : "Active account";
  }
  get createdAt() {
    return (this.invite ?? this.account).createdAt;
  }
  get canChangeInvitation() {
    return canEditInvitation(this.invite?.status);
  }
  applyDetails(details) {
    if (details.account && !sameAccount(details.invite?.account, details.account))
      throw new Error("Invalid invitation account");
    this.invite = details.invite;
    this.account = details.account;
    this.activity = details.activity;
  }
  updateAccount(replacement) {
    if (!sameAccount(this.account, replacement)) throw new Error("Invalid account identity");
    this.account = replacement;
  }
}

function rows(accounts, invites) {
  const unlinked = new Set(accounts);
  const entries = [];
  for (const invitation of invites) {
    const account = accounts.find((item) => sameAccount(item, invitation.account));
    unlinked.delete(account);
    entries.push(new DirectoryEntry(invitation, account));
  }
  for (const account of unlinked) entries.push(new DirectoryEntry(null, account));
  return entries.sort((a, b) => b.createdAt - a.createdAt || a.hash.localeCompare(b.hash));
}

export class AccountDirectory {
  #offers = new Map();
  constructor({ accounts, invites, scopes, nodes, routing }) {
    this.nodes = nodes;
    this.scopes = new Map(scopes.map(({ id, name }) => [id, name]));
    for (const home of nodes) {
      const allowed = grantedScopes(home.scopes);
      for (const scope of scopes) {
        if (!allowed.has(scope.id)) continue;
        const option = this.#offers.get(scope) ?? { scope, homes: [], single: assignedByAccount(routing, scope.id) };
        option.homes.push(home);
        this.#offers.set(scope, option);
      }
    }
    this.entries = rows(accounts, invites);
  }
  get options() {
    return Array.from(this.#offers.values());
  }
  fromLocation(hash) {
    const params = new URLSearchParams(hash.slice(1));
    if (params.has("invite")) return this.entries.find((entry) => entry.invite?.id === params.get("invite"));
    if (params.has("account"))
      return this.entries.find((entry) => !entry.invite && entry.account.username === params.get("account"));
    return null;
  }
  grantsFor(choices) {
    const homes = new Map(),
      chosen = new Set();
    for (const { scope, home } of choices) {
      const offer = this.#offers.get(scope);
      if (!offer) throw new Error("Invalid grant scope");
      if (home === null) continue;
      if (!offer.homes.includes(home) || chosen.has(offer)) throw new Error("Invalid grant home");
      if (offer.single) chosen.add(offer);
      const grants = homes.get(home) ?? new Set();
      grants.add(scope.id);
      homes.set(home, grants);
    }
    return Array.from(homes, ([home, grants]) => ({ node: home.id, scopes: [...grants] }));
  }
}
