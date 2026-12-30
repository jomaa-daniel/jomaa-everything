import { Rejection } from "./rejection.js";
import { replaceFile } from "./secrets/atomic-write.js";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  applyEnvChanges,
  EnvError,
  envValues,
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

export class EnvFiles {
  readonly #allowed: Set<string>;
  #pending = Promise.resolve();
  constructor(
    private readonly root: string,
    readonly files: readonly string[],
    private readonly minPassword: number,
  ) {
    this.#allowed = new Set(files);
  }

  async #read(file: string) {
    if (!this.#allowed.has(file)) throw new SecretsError(400, "that file is not one of the editable files");
    try {
      const target = await realpath(join(this.root, file));
      return { target, env: parseEnv(await readFile(target, "utf8")) };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw new SecretsError(404, file + " does not exist");
      throw error;
    }
  }

  async #summary(file: string): Promise<FileSummary> {
    try {
      const { env } = await this.#read(file);
      const keys = Array.from(envValues(env), ([key, value]) => ({
        key,
        hasValue: !!value,
        masked: value ? mask : "",
      }));
      return { file, exists: true, keys };
    } catch (error) {
      if (error instanceof SecretsError && error.status === 404) return { file, exists: false, keys: [] };
      throw error;
    }
  }
  list() {
    return Promise.all(Array.from(this.#allowed, (file) => this.#summary(file)));
  }
  async reveal(file: string, key: string) {
    if (!keyPattern.test(key)) throw new SecretsError(400, "invalid key");
    const { env } = await this.#read(file);
    const value = envValue(env, key);
    if (value === null) throw new SecretsError(404, `${key} is not in ${file}`);
    return value;
  }

  /** Resolve symlinks and reread the file only when this save reaches the front of the queue. */
  save(file: string, changes: readonly EnvChange[], check: () => void) {
    const edits = changes.map((edit) => ({ ...edit }));
    const write = this.#pending.then(async () => {
      check();
      const { target, env } = await this.#read(file);
      try {
        const next = applyEnvChanges(env, edits, this.minPassword);
        await replaceFile(target, serializeEnv(next), check);
      } catch (error) {
        if (error instanceof EnvError) throw new SecretsError(400, error.message);
        throw error;
      }
    });
    this.#pending = write.catch(() => undefined);
    return write;
  }
}
