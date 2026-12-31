import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { AccountError, passwordLength } from "./access.js";

const keyLength = 64;
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;

const derive = promisify<string, Buffer, number, Buffer>(scrypt);
const saltBytes = 16;

export async function hashPassword(password: string) {
  const salt = randomBytes(saltBytes);
  const hash = await derive(password, salt, keyLength);
  return [salt.toString("hex"), hash.toString("hex")].join(":");
}

export async function passwordMatches(password: string, stored: string) {
  const offset = 2 * saltBytes;
  if (stored.length !== offset + 1 + 2 * keyLength || stored[offset] !== ":") return false;
  const salt = Buffer.from(stored.slice(0, offset), "hex");
  const expected = Buffer.from(stored.slice(offset + 1), "hex");
  if (salt.length !== saltBytes || expected.length !== keyLength) return false;
  return timingSafeEqual(await derive(password, salt, keyLength), expected);
}

export function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Verifies unknown usernames against this so a miss takes as long as a wrong password. */
export const absentHash = `${"00".repeat(saltBytes)}:${"00".repeat(keyLength)}`;

export function validUsername(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (usernamePattern.test(normalized)) return normalized;
  throw new AccountError(
    400,
    "Username must be 3 to 32 characters: letters, digits, dots, dashes, or underscores, starting with a letter or digit",
  );
}

export function validPassword(value: string): void {
  const { min, max } = passwordLength;
  if (value.length >= min && value.length <= max) return;
  throw new AccountError(400, `Password must contain ${min} to ${max} characters`);
}
