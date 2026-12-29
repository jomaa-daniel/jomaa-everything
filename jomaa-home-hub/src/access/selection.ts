import { HttpError } from "../http/message.js";
type Directory = { account(username: string): { createdAt: number } | null };

export function expectedCreation(tag: string | undefined) {
  if (tag === undefined) return;
  const match = /^"(0|[1-9]\d*)"$/.exec(tag);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new HttpError(412, "Invalid account selection");
  return Number(match[1]);
}

export function selectAccount(directory: Directory, name: string, tag: string | undefined) {
  const selected = directory.account(name.trim().toLowerCase());
  const expected = expectedCreation(tag);
  if (expected !== undefined && selected?.createdAt !== expected)
    throw new HttpError(412, "Account changed. Refresh before editing.");
  if (!selected) throw new HttpError(404, "Account not found");
  return selected.createdAt;
}
