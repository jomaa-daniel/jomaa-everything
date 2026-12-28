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
  const [salt, hash, extra] = stored.split(":");
  if (!salt || !hash || extra !== undefined || salt.length !== 2 * saltBytes || hash.length !== 2 * keyLength)
    return false;
  const saltBuffer = Buffer.from(salt, "hex"),
    reference = Buffer.from(hash, "hex");
  if (saltBuffer.length !== saltBytes || reference.length !== keyLength) return false;
  const actual = await derive(password, saltBuffer, keyLength);
  return timingSafeEqual(actual, reference);
}

export function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Verifies unknown usernames against this so a miss takes as long as a wrong password. */
export const absentHash = `${"00".repeat(16)}:${"00".repeat(keyLength)}`;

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
