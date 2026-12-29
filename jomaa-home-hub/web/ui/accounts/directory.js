import { sameAccount, canEditInvitation, InviteStatus } from "../../../dist/access/protocol.js";
import { assignedByAccount, grantedScopes } from "../access.js";

/** Invitation identity and account creation time survive list refreshes independently. */
export class AccountDirectory {
  constructor({ accounts, invites, scopes, nodes, routing }) {
    this.nodes = nodes;
    this.scopes = new Map(scopes.map((scope) => [scope.id, scope.name]));
    const options = new Map();
    for (const node of nodes) {
      const grants = grantedScopes(node.scopes);
      for (const scope of scopes) {
        if (!grants.has(scope.id)) continue;
        if (!options.has(scope)) options.set(scope, { scope, homes: [], single: assignedByAccount(routing, scope.id) });
        options.get(scope).homes.push(node);
      }
    }
    this.options = [...options.values()];
    const unlinked = new Set(accounts);
    this.entries = invites.map((invite) => {
      const account = accounts.find((entry) => sameAccount(invite.account, entry));
      if (account) unlinked.delete(account);
      return new DirectoryEntry(invite, account);
    });
    for (const account of unlinked) this.entries.push(new DirectoryEntry(null, account));
    this.entries.sort((a, b) => b.createdAt - a.createdAt || a.hash.localeCompare(b.hash));
  }
  fromLocation(hash) {
    const address = readSelection(hash);
    if (address === null) return null;
    return this.entries.find((entry) => entry.hash === address);
  }
  grantsFor(choices) {
    const selected = new Map();
    const assigned = new Set();
    for (const { home, scope } of choices) {
      const option = this.options.find((item) => item.scope === scope);
      if (!option) throw new Error("Invalid grant scope");
      if (home === null) continue;
      if (!option.homes.includes(home) || (option.single && assigned.has(scope))) throw new Error("Invalid grant home");
      assigned.add(scope);
      if (!selected.has(home)) selected.set(home, new Set());
      selected.get(home).add(scope);
    }
    return [...selected].map(([home, scopes]) => ({ node: home.id, scopes: [...scopes].map((scope) => scope.id) }));
  }
}

const lifecycle = new Map([
  [InviteStatus.Pending, { label: () => "Unused" }],
  [InviteStatus.Expired, { label: () => "Expired" }],
  [InviteStatus.Revoked, { label: () => "Revoked" }],
  [InviteStatus.Used, { label: (account) => (account ? "Account created" : "Account deleted") }],
]);

class DirectoryEntry {
  #invite;
  #state;
  set invite(value) {
    const state = value === null ? null : lifecycle.get(value?.status);
    if (this.#invite && this.#invite.id !== value?.id) throw new Error("Invalid invitation identity");
    if (this.#invite?.account && !sameAccount(this.#invite.account, value.account))
      throw new Error("Invalid invitation account");
    if (state === undefined) throw new Error("Invalid invitation state");
    this.#invite = value;
    this.#state = state;
  }
  get invite() {
    return this.#invite;
  }
  constructor(invite, account) {
    this.invite = invite;
    this.account = account;
    const address = invite ? { invite: invite.id } : { account: account.username };
    this.hash = new URLSearchParams(address).toString();
  }
  get createdAt() {
    return this.invite?.createdAt ?? this.account.createdAt;
  }
  get status() {
    return this.#state?.label(this.account) ?? "Active account";
  }
  get canChangeInvitation() {
    return canEditInvitation(this.invite?.status);
  }
  updateAccount(account) {
    if (!sameAccount(this.account, account)) throw new Error("Invalid account identity");
    this.account = account;
  }
  applyDetails({ invite, account, activity }) {
    if (account && !sameAccount(invite?.account, account)) throw new Error("Invalid invitation account");
    this.invite = invite;
    this.account = account;
    this.activity = activity;
  }
}

function readSelection(hash) {
  const params = new URLSearchParams(hash.slice(1));
  if (params.has("invite")) return new URLSearchParams({ invite: params.get("invite") }).toString();
  if (params.has("account")) return new URLSearchParams({ account: params.get("account") }).toString();
  return null;
}
