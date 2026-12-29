/** The pages an account can be granted, by scope ID. */
export const ScopeId = {
  Lights: "lights",
  Devices: "devices",
  Manage: "manage",
  Cameras: "cameras",
  Pico: "pico",
} as const;

export const scopes = [
  { id: ScopeId.Lights, name: "Lights", description: "Control rooms at /lights." },
  {
    id: ScopeId.Devices,
    name: "Device health",
    description: "View device details, logs, and pairing at /manage.",
  },
  { id: ScopeId.Manage, name: "Device organization", description: "Edit types, groups, and assignments at /manage." },
  {
    id: ScopeId.Cameras,
    name: "Cameras",
    description: "View live video, activity, snapshots, and recordings at /cameras.",
  },
  {
    id: ScopeId.Pico,
    name: "Shared Pico boards",
    description: "Open assigned copies in Pico Debug and try switches and voltages.",
  },
] as const;

export type Scope = (typeof scopes)[number]["id"];

const byScope = new Map<string, (typeof scopes)[number]>(scopes.map((entry) => [entry.id, entry]));
export function isScope(value: unknown): value is Scope {
  return typeof value === "string" && byScope.has(value);
}

export function refusal(scope: Scope) {
  const rule = byScope.get(scope);
  return `Your account does not have access to ${rule?.name ?? scope}. Ask the hub owner to grant it.`;
}

export const Routing = { Account: "account", Request: "request" } as const;
export const InviteStatus = { Pending: "pending", Expired: "expired", Used: "used", Revoked: "revoked" } as const;

export function routingPolicy(value: unknown) {
  if (value === Routing.Account || value === Routing.Request) return value;
  throw new Error("Invalid routing policy");
}

export function assignedByAccount(routing: Readonly<Record<Scope, unknown>>, scope: Scope) {
  if (!isScope(scope)) throw new Error("Invalid routing policy");
  return routingPolicy(routing[scope]) === Routing.Account;
}

/** Expiry can be extended. A claimed or revoked link is final. */
export function canEditInvitation(status: unknown) {
  return status === InviteStatus.Pending || status === InviteStatus.Expired;
}

type AccountIdentity = { username: string; createdAt: number };
export function sameAccount(expected: AccountIdentity | null, actual: AccountIdentity | null) {
  return !!expected && !!actual && expected.username === actual.username && expected.createdAt === actual.createdAt;
}

/** The request path identifies the username, the tag identifies its creation. */
export function accountTag(account: AccountIdentity) {
  return '"' + String(account.createdAt) + '"';
}
