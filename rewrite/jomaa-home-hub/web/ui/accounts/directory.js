/** Invitation identity and account creation time survive list refreshes independently. */
export class AccountDirectory {
  constructor({ accounts, invites, scopes, nodes, routing }) {
    this.nodes = nodes;
    this.scopes = new Map(scopes.map((scope) => [scope.id, scope.name]));
    const allowed = nodes.flatMap((node) => scopes.filter((scope) => node.scopes.includes(scope.id)));
    this.options = [...new Set(allowed)].map((scope) => ({
      scope,
      homes: nodes.filter((node) => node.scopes.includes(scope.id)),
      single: routing[scope.id] === "account",
    }));
    const unlinked = new Set(accounts);
    this.entries = invites.map((invite) => {
      const account = accounts.find(
        ({ username, createdAt }) => username === invite.account?.username && createdAt === invite.account.createdAt,
      );
      if (account) unlinked.delete(account);
      return new DirectoryEntry(invite, account);
    });
    for (const account of unlinked) this.entries.push(new DirectoryEntry(null, account));
    this.entries.sort((a, b) => b.createdAt - a.createdAt || a.hash.localeCompare(b.hash));
  }
  find(hash) {
    return this.entries.find((entry) => entry.hash === hash);
  }
}

const invitationStatus = Object.freeze({
  pending: "Unused",
  used: "Account created",
  expired: "Expired",
  revoked: "Revoked",
});

class DirectoryEntry {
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
    if (!this.invite) return "Active account";
    if (this.invite.status === "used" && !this.account) return "Account deleted";
    return invitationStatus[this.invite.status];
  }
  get canChangeInvitation() {
    return this.invite?.status === "pending" || this.invite?.status === "expired";
  }
  applyDetails({ invite, account, activity }) {
    this.invite = invite;
    this.account = account;
    this.activity = activity;
  }
}

export function readSelection(hash) {
  const params = new URLSearchParams(hash.slice(1));
  if (params.has("invite")) return new URLSearchParams({ invite: params.get("invite") }).toString();
  if (params.has("account")) return new URLSearchParams({ account: params.get("account") }).toString();
  return null;
}

export function grantsFor(choices) {
  const selected = new Map();
  for (const { node, scope } of choices) {
    if (!node) continue;
    if (!selected.has(node)) selected.set(node, []);
    selected.get(node).push(scope);
  }
  return [...selected].map(([node, scopes]) => ({ node, scopes }));
}
