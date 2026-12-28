export class JsonShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonShapeError";
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new JsonShapeError(error instanceof Error ? error.message : String(error));
  }
}

export function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const stringValue = (value: unknown): value is string => typeof value === "string";
const boolValue = (value: unknown): value is boolean => typeof value === "boolean";
const numberValue = (value: unknown): value is number => typeof value === "number";
const whole = (value: unknown): value is number => Number.isSafeInteger(value);
const listValue = (value: unknown): value is readonly unknown[] => Array.isArray(value);

/** Decode the input at its boundary. Only own properties count as submitted fields. */
export class Fields {
  private readonly fields: Readonly<Record<string, unknown>>;
  constructor(
    value: unknown,
    private readonly where: string,
  ) {
    if (!isObject(value)) throw new JsonShapeError(where + " must be an object");
    this.fields = value;
  }
  has(key: string) {
    return Object.hasOwn(this.fields, key);
  }
  value(key: string): unknown {
    return this.has(key) ? (this.fields[key] ?? null) : null;
  }
  exact(...keys: string[]) {
    return this.only(...keys).required(...keys);
  }
  only(...keys: string[]) {
    const extra = Object.keys(this.fields).find((k) => !keys.includes(k));
    if (extra !== undefined) throw new JsonShapeError("unknown field " + JSON.stringify(extra));
    return this;
  }
  required(...keys: string[]) {
    const absent = keys.find((k) => !this.has(k));
    if (absent !== undefined) throw new JsonShapeError("missing field " + JSON.stringify(absent));
    return this;
  }
  private decode<T>(key: string, expected: string, valid: (value: unknown) => value is T): T | null {
    const value = this.value(key);
    if (value === null) return null;
    if (!valid(value)) throw new JsonShapeError(`${this.where} ${key} must be ${expected}`);
    return value;
  }
  string(key: string) {
    return this.decode(key, "a string", stringValue);
  }
  bool(key: string) {
    return this.decode(key, "true or false", boolValue);
  }
  int(key: string) {
    return this.decode(key, "a whole number", whole);
  }
  number(key: string) {
    return this.decode(key, "a number", numberValue);
  }
  list(key: string) {
    return this.decode(key, "a list", listValue) ?? [];
  }
}
