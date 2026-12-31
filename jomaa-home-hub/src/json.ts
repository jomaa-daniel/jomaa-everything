export class JsonShapeError extends Error {
  override name = "JsonShapeError";
}
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new JsonShapeError(error instanceof Error ? error.message : String(error));
  }
}

export function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class Fields {
  readonly #data: Readonly<Record<string, unknown>>;
  constructor(
    value: unknown,
    private readonly where: string,
  ) {
    if (!isObject(value)) throw new JsonShapeError(where + " must be an object");
    this.#data = value;
  }
  has(key: string) {
    return Object.hasOwn(this.#data, key);
  }
  value(key: string): unknown {
    return this.has(key) ? (this.#data[key] ?? null) : null;
  }
  only(...keys: string[]) {
    for (const key of Object.keys(this.#data)) {
      if (!keys.includes(key)) throw new JsonShapeError("unknown field " + JSON.stringify(key));
    }
    return this;
  }
  required(...keys: string[]) {
    for (const key of keys) {
      if (!this.has(key)) throw new JsonShapeError("missing field " + JSON.stringify(key));
    }
    return this;
  }
  exact(...keys: string[]) {
    return this.only(...keys).required(...keys);
  }
  #invalid(key: string, expected: string): never {
    throw new JsonShapeError(`${this.where} ${key} must be ${expected}`);
  }
  string(key: string) {
    const value = this.value(key);
    return value === null || typeof value === "string" ? value : this.#invalid(key, "a string");
  }
  bool(key: string) {
    const value = this.value(key);
    return value === null || typeof value === "boolean" ? value : this.#invalid(key, "true or false");
  }
  number(key: string) {
    const value = this.value(key);
    return value === null || typeof value === "number" ? value : this.#invalid(key, "a number");
  }
  int(key: string) {
    const value = this.value(key);
    return value === null || (typeof value === "number" && Number.isSafeInteger(value))
      ? value
      : this.#invalid(key, "a whole number");
  }
  list(key: string): readonly unknown[] {
    const value = this.value(key) ?? [];
    return Array.isArray(value) ? value : this.#invalid(key, "a list");
  }
}
