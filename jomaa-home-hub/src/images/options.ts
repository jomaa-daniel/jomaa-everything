import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import type { ImageSettings } from "./types.js";

export const imageConfigFile = new URL("jomaa-images/config.json", releaseRoot);

export function imageConfig() {
  return new ImageSection(parseJson(readFileSync(imageConfigFile, "utf8")), "image");
}

export class ImageSection extends Fields {
  constructor(
    value: unknown,
    private readonly section: string,
  ) {
    super(value, section);
  }
  child(name: string) {
    return new ImageSection(this.value(name), name);
  }
  #nonNull<T>(value: T | null, key: string): T {
    if (value === null) throw new Error(`Missing ${this.section} setting ${key}`);
    return value;
  }
  whole(name: string) {
    return this.#nonNull(this.int(name), name);
  }
  numeric(name: string) {
    return this.#nonNull(this.number(name), name);
  }
  text(name: string) {
    return this.#nonNull(this.string(name), name);
  }
  flag(name: string) {
    return this.#nonNull(this.bool(name), name);
  }
  positive(name: string) {
    const n = this.int(name);
    if (n && n > 0) return n;
    throw new Error(`Invalid ${this.section} setting ${name}`);
  }
  command() {
    return this.list("command").map((arg) => {
      if (typeof arg === "string" && arg) return arg;
      throw new Error(`Invalid ${this.section} command`);
    });
  }
}

export function imageSettings(): ImageSettings {
  const options = imageConfig();
  const command = options.command();
  if (!command.length) throw new Error("Invalid image command");
  const runStateFile = options.string("runStateFile");
  if (!runStateFile || /^(?:\/|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/.test(runStateFile))
    throw new Error("Invalid runStateFile");
  return {
    command,
    runStateFile,
    maxRequestBytes: options.positive("maxRequestBytes"),
    maxOutputBytes: options.positive("maxOutputBytes"),
    historyLimit: options.positive("historyLimit"),
    pollMilliseconds: options.positive("pollMilliseconds"),
    flashTimeoutSeconds: options.positive("flashTimeoutSeconds"),
    inspectionTimeoutSeconds: options.positive("inspectionTimeoutSeconds"),
    commandTimeoutSeconds: options.positive("commandTimeoutSeconds"),
  };
}
