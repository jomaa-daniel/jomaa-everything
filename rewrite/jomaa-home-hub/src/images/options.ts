import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import type { ImageSettings } from "./types.js";
export const imageConfigFile = new URL("jomaa-images/config.json", releaseRoot);
export function imageSettings(): ImageSettings {
  const f = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "image settings");
  const command = f.list("command").filter((x): x is string => typeof x === "string" && x !== "");
  if (!command.length || command.length !== f.list("command").length) throw new Error("Invalid image command");
  const state = f.string("runStateFile");
  if (!state || state.startsWith("/") || state.split("/").includes("..")) throw new Error("Invalid runStateFile");
  const positive = (key: string) => {
    const value = f.int(key);
    if (value === null || value < 1) throw new Error(`Invalid image setting ${key}`);
    return value;
  };
  return {
    command,
    runStateFile: state,
    pollMilliseconds: positive("pollMilliseconds"),
    historyLimit: positive("historyLimit"),
    commandTimeoutSeconds: positive("commandTimeoutSeconds"),
    inspectionTimeoutSeconds: positive("inspectionTimeoutSeconds"),
    flashTimeoutSeconds: positive("flashTimeoutSeconds"),
    maxOutputBytes: positive("maxOutputBytes"),
    maxRequestBytes: positive("maxRequestBytes"),
  };
}
