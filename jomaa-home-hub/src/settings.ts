import { readFileSync } from "node:fs";
import { parseDeploySettings, parseSettings } from "./startup/settings.js";
export * from "./startup/settings.js";
/** The hub's settings file, next to package.json. */
export const settingsFile = new URL("../settings.json", import.meta.url);

/** The repository release the hub runs from: the folder above the hub's folder. */
export const releaseRoot = new URL("../../", import.meta.url);

export const settings = parseSettings(readFileSync(settingsFile, "utf8"));

export const deploySettings = parseDeploySettings(
  readFileSync(new URL(settings.secrets.deployConfig, releaseRoot), "utf8"),
);
