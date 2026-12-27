import { readFileSync } from "node:fs";
import { deploySettings, releaseRoot } from "./settings.js";
import { parseCatalog } from "./startup/catalog.js";
export * from "./startup/catalog.js";
export const catalog = parseCatalog(readFileSync(new URL(deploySettings.nodesFile, releaseRoot), "utf8"));
