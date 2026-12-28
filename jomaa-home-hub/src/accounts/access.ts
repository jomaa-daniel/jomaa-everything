import { settings } from "../settings.js";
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

/** Whether a request may use a scope: signed out (401), signed in without the scope (403), or allowed. */
export type Access = "signed-out" | "forbidden" | "allowed";

export class AccountError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Grant {
  node: string;
  scopes: Scope[];
}

export interface Account {
  username: string;
  grants: Grant[];
  createdAt: number;
}

export const InviteStatus = { Pending: "pending", Expired: "expired", Used: "used", Revoked: "revoked" } as const;
export interface Invite {
  grants: Grant[];
  id: string;
  createdAt: number;
  expiresAt: number;
  status: (typeof InviteStatus)[keyof typeof InviteStatus];
  account: Pick<Account, "username" | "createdAt"> | null;
  revokedAt: number | null;
}

export interface InviteActivity {
  days: { date: string; count: number }[];
  total: number;
  lastAccessAt: number | null;
  chartDays: number;
}

export const dayMs = 24 * 60 * 60_000;
export const sessionLifetimeMs = settings.accounts.sessionLifetimeDays * dayMs;
export const inviteLifetimeMs = settings.accounts.inviteLifetimeDays * dayMs;
export const passwordLength = settings.accounts.passwordLength;
