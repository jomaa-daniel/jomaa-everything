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
