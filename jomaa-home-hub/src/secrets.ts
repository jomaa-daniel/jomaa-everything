import { Rejection } from "./rejection.js";
import { replaceFile } from "./secrets/atomic-write.js";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  applyEnvChanges,
  EnvError,
  envKeys,
  envValue,
  keyPattern,
  parseEnv,
  serializeEnv,
  type EnvChange,
} from "./envfile.js";

/** Shown in place of every value that is set. */
export const mask = "••••••••";

/** A request the Secrets page refuses, with its HTTP status. Messages never contain values. */
export class SecretsError extends Rejection {}

export interface KeySummary {
  key: string;
  masked: string;
  hasValue: boolean;
}

export interface FileSummary {
  file: string;
  exists: boolean;
  keys: KeySummary[];
}

class EditableFile {
  constructor(
    readonly file: string,
    private readonly path: string,
    private readonly minPassword: number,
  ) {}
  async #load() {
    try {
      const target = await realpath(this.path);
      const raw = await readFile(target, "utf8");
      return { target, env: parseEnv(raw) };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }
  async #require() {
    const current = await this.#load();
    if (!current) throw new SecretsError(404, this.file + " does not exist");
    return current;
  }
  async summary(): Promise<FileSummary> {
    const current = await this.#load();
    const keys: KeySummary[] = [];
    if (current) {
      for (const key of envKeys(current.env)) {
        const hasValue = Boolean(envValue(current.env, key));
        keys.push({ key, hasValue, masked: hasValue ? mask : "" });
      }
    }
    return { file: this.file, exists: current !== null, keys };
  }
  async value(key: string) {
    const { env } = await this.#require();
    const value = envValue(env, key);
    if (value !== null) return value;
    throw new SecretsError(404, `${key} is not in ${this.file}`);
  }
  async update(changes: readonly EnvChange[], check: () => void) {
    check();
    const { target, env } = await this.#require();
    try {
      const edited = applyEnvChanges(env, changes, this.minPassword);
      await replaceFile(target, serializeEnv(edited), check);
    } catch (error) {
      if (error instanceof EnvError) throw new SecretsError(400, error.message);
      throw error;
    }
  }
}

export class EnvFiles {
  readonly #entries: Map<string, EditableFile>;
  #pending = Promise.resolve();
  constructor(
    root: string,
    readonly files: readonly string[],
    minPassword: number,
  ) {
    this.#entries = new Map(files.map((name) => [name, new EditableFile(name, join(root, name), minPassword)]));
  }
  #entry(name: string) {
    const file = this.#entries.get(name);
    if (!file) throw new SecretsError(400, "that file is not one of the editable files");
    return file;
  }
  list() {
    return Promise.all(Array.from(this.#entries.values(), (entry) => entry.summary()));
  }
  async reveal(file: string, key: string) {
    if (!keyPattern.test(key)) throw new SecretsError(400, "invalid key");
    return this.#entry(file).value(key);
  }
  /** Every queued update opens the latest contents after the previous write has completed. */
  async save(file: string, changes: readonly EnvChange[], check: () => void) {
    const entry = this.#entry(file);
    const edits = changes.map((change) => ({ ...change }));
    const operation = this.#pending.then(() => entry.update(edits, check));
    this.#pending = operation.catch(() => undefined);
    await operation;
  }
}
