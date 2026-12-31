import { isAbsolute } from "node:path";
import { Fields } from "../json.js";
type Reader<T> = (input: unknown, name: string) => T;
type Schema<T> = { [K in keyof T]: Reader<T[K]> };

/** Each field reader provides the type and the validation rule for its value. */
export function section<T extends object>(schema: Schema<T>, allowExtra = false): Reader<T> {
  const readers = Object.entries<Reader<unknown>>(schema);
  const keys = readers.map(([key]) => key);
  return (raw, path) => {
    const fields = new Fields(raw, path);
    if (!allowExtra) fields.only(...keys);
    const values = readers.map(([key, read]) => [key, read(fields.value(key), path + "." + key)] as const);
    return Object.fromEntries(values) as T;
  };
}
export function text(raw: unknown, path: string) {
  if (typeof raw !== "string" || !raw) throw new Error(path + " must be a non-empty string");
  return raw;
}
export function positive(raw: unknown, path: string) {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1)
    throw new Error(path + " must be a whole number of at least 1");
  return raw;
}
export function flag(raw: unknown, path: string) {
  if (typeof raw !== "boolean") throw new Error(path + " must be a boolean");
  return raw;
}

export function repositoryPath(raw: unknown, path: string) {
  const name = text(raw, path);
  const parts = name.split("/");
  if (isAbsolute(name) || parts.includes("..") || parts.includes(""))
    throw new Error(path + " must be a path inside the repository");
  return name;
}
export function fileName(raw: unknown, path: string) {
  const value = repositoryPath(raw, path);
  if (value.includes("/") || value === ".") throw new Error(path + " must be a file name");
  return value;
}
