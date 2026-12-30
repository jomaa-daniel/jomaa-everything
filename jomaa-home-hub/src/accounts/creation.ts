import type { Rejection } from "../rejection.js";
import type { DatabaseSync } from "node:sqlite";

/** Both sign-up paths reserve an identity inside the invitation claim transaction. */
export function accountCreatedAt(db: DatabaseSync, username: string, now: number) {
  const previous = db.prepare("SELECT MAX(joined_at) AS latest FROM invite_outcomes WHERE username=?").get(username)?.[
    "latest"
  ];
  if (previous === null) return now;
  if (typeof previous !== "number" || !Number.isSafeInteger(previous + 1))
    throw new Error("Invalid previous account creation time");
  return Math.max(now, previous + 1);
}

/** Preview and commit must refer to the same creation of a username. */
export function selectedAccount<T extends { createdAt: number }>(
  current: T | null,
  expected: number | undefined,
  Failure: typeof Rejection,
): T {
  if (expected !== undefined && current?.createdAt !== expected)
    throw new Failure(412, "Account changed. Refresh before editing.");
  if (!current) throw new Failure(404, "Account not found");
  return current;
}
