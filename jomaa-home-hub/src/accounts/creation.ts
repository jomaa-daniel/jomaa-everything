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
