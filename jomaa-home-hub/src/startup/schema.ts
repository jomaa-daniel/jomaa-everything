import { isAbsolute } from "node:path";
import { Fields } from "../json.js";
type Reader<T> = (input: unknown, name: string) => T;
type Schema<T> = { [K in keyof T]: Reader<T[K]> };

/** Each field reader provides the type and the validation rule for its value. */
export function section<T extends object>(schema: Schema<T>, allowExtra = false): Reader<T> {
  const keys = Object.keys(schema) as (keyof T & string)[];
  return (raw, path) => {
    const fields = new Fields(raw, path);
    if (!allowExtra) fields.only(...keys);
    const result = {} as T;
    for (const key of keys) result[key] = schema[key](fields.value(key), path + "." + key);
    return result;
  };
}
export function text(raw: unknown, path: string) {
  if (typeof raw !== "string" || !raw) throw new Error(path + " must be a non-empty string");
  return raw;
}
export function positive(raw: unknown, path: string) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1) return raw;
  throw new Error(path + " must be a whole number of at least 1");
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
