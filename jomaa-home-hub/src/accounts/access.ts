import { Rejection } from "../rejection.js";
import { settings } from "../settings.js";
import type { Scope, InviteStatus } from "../access/protocol.js";
export * from "../access/protocol.js";

/** Whether a request may use a scope: signed out (401), signed in without the scope (403), or allowed. */
export type Access = "signed-out" | "forbidden" | "allowed";

export class AccountError extends Rejection {}

export interface Grant {
  node: string;
  scopes: Scope[];
}

export interface Account {
  username: string;
  grants: Grant[];
  createdAt: number;
}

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
