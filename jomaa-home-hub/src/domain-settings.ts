import { readFileSync } from "node:fs";
import { Fields, parseJson } from "./json.js";

const domainFile = new URL("../config/domain.json", import.meta.url);
const deployFile = new URL("../deploy.json", import.meta.url);

function positive(fields: Fields, key: string) {
  const n = fields.int(key);
  if (n === null || n < 1) throw new Error(`Expected a positive integer for ${key}`);
  return n;
}

function fileName(fields: Fields, key: string) {
  const value = fields.string(key);
  if (!value || value.includes("/") || value === "." || value === "..") throw new Error(`Invalid ${key}`);
  return value;
}

function section(value: unknown, name: string, ...keys: string[]) {
  return new Fields(value, name).only(...keys).required(...keys);
}

export function parseDomain(text: string) {
  const f = section(parseJson(text), "domain", "sqliteBusyMs", "layout", "matter", "govee", "health");
  const light = section(f.value("layout"), "layout", "timeoutMs", "maxBytes", "command");
  const m = section(
    f.value("matter"),
    "matter",
    "endpoint",
    "minKelvin",
    "maxKelvin",
    "maxNodeIdAttempts",
    "inventoryFile",
    "otaDirectory",
    "initialRetryMs",
    "maxRetryMs",
    "probeMs",
  );
  const g = section(f.value("govee"), "govee", "baseURL", "timeoutMs", "maxBytes");
  const h = section(
    f.value("health"),
    "health",
    "retentionDays",
    "intervalSeconds",
    "reportMinimumMs",
    "offlineMinimumSeconds",
    "offlineIntervals",
    "logLimit",
    "logMax",
  );
  const command = light.list("command");
  const [executable, script] = command;
  if (
    command.length !== 2 ||
    typeof executable !== "string" ||
    !executable ||
    typeof script !== "string" ||
    script.split("/").some((s) => !s || s === ".." || s === ".")
  )
    throw new Error("Invalid layout command");
  const baseURL = new URL(g.string("baseURL") ?? "");
  if (baseURL.protocol !== "https:" || baseURL.href !== baseURL.origin + "/") throw new Error("Invalid Govee origin");
  const matter = {
    endpoint: positive(m, "endpoint"),
    minKelvin: positive(m, "minKelvin"),
    maxKelvin: positive(m, "maxKelvin"),
    maxNodeIdAttempts: positive(m, "maxNodeIdAttempts"),
    inventoryFile: fileName(m, "inventoryFile"),
    otaDirectory: fileName(m, "otaDirectory"),
    initialRetryMs: positive(m, "initialRetryMs"),
    maxRetryMs: positive(m, "maxRetryMs"),
    probeMs: positive(m, "probeMs"),
  };
  if (matter.minKelvin >= matter.maxKelvin || matter.initialRetryMs > matter.maxRetryMs)
    throw new Error("Invalid Matter ranges");
  const health = {
    retentionDays: positive(h, "retentionDays"),
    intervalSeconds: positive(h, "intervalSeconds"),
    reportMinimumMs: positive(h, "reportMinimumMs"),
    offlineMinimumSeconds: positive(h, "offlineMinimumSeconds"),
    offlineIntervals: positive(h, "offlineIntervals"),
    logLimit: positive(h, "logLimit"),
    logMax: positive(h, "logMax"),
  };
  if (
    health.logLimit > health.logMax ||
    health.intervalSeconds < 15 ||
    health.intervalSeconds > 3600 ||
    health.retentionDays > 3650
  )
    throw new Error("Invalid reporter limits");
  return {
    sqliteBusyMs: positive(f, "sqliteBusyMs"),
    layout: { executable, script, timeoutMs: positive(light, "timeoutMs"), maxBytes: positive(light, "maxBytes") },
    matter,
    govee: { baseURL: baseURL.origin, timeoutMs: positive(g, "timeoutMs"), maxBytes: positive(g, "maxBytes") },
    health,
  };
}
const deployment = new Fields(parseJson(readFileSync(deployFile, "utf8")), "deployment");
const origin = deployment.string("origin");
const applicationHosts = new Set<string>();
for (const item of deployment.list("routes")) {
  const route = new Fields(item, "route");
  const name = route.string("hostname");
  if (!name) throw new Error("Missing route hostname");
  const pattern = route.string("path");
  if (!pattern) continue;
  const app = new RegExp(pattern);
  if (app.test("/") && app.test("/home")) applicationHosts.add(name.toLowerCase());
}

export function landingPage(host: string | undefined) {
  const hostname = host?.split(":")[0]?.toLowerCase();
  return hostname && applicationHosts.has(hostname) ? "/home" : "/manage";
}
const port = new URL(origin ?? "").port;
if (!port) throw new Error("Missing deployment port");
export const domain = { ...parseDomain(readFileSync(domainFile, "utf8")), listen: `:${port}` };
