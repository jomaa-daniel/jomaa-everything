import { selectedAccount } from "../accounts/creation.js";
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
  return selectedAccount(selected, expectedCreation(tag), HttpError).createdAt;
}
