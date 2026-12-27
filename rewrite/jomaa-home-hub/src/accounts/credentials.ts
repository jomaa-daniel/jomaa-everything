import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { AccountError, passwordLength } from "./access.js";

const keyLength = 64;
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function hashScrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await hashScrypt(password, salt)).toString("hex")}`;
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(":");
  const expected = Buffer.from(hash, "hex");
  const actual = await hashScrypt(password, Buffer.from(salt, "hex"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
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
  const name = value.trim().toLowerCase();
  if (!usernamePattern.test(name))
    throw new AccountError(
      400,
      "Username must be 3 to 32 characters: letters, digits, dots, dashes, or underscores, starting with a letter or digit",
    );
  return name;
}

export function validPassword(value: string): void {
  if (value.length < passwordLength.min || value.length > passwordLength.max)
    throw new AccountError(400, `Password must contain ${passwordLength.min} to ${passwordLength.max} characters`);
}
