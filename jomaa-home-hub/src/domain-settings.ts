import { positive, section, text, fileName, repositoryPath } from "./startup/schema.js";
import { readFileSync } from "node:fs";
import { Fields, parseJson } from "./json.js";

const domainFile = new URL("../config/domain.json", import.meta.url);
const deployFile = new URL("../deploy.json", import.meta.url);

function command(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) throw new Error("Invalid layout command");
  const executable = text(value[0], "layout executable");
  const script = repositoryPath(value[1], "layout script");
  if (script.split("/").includes(".")) throw new Error("Invalid layout command");
  return { executable, script };
}

function goveeOrigin(value: unknown) {
  const url = new URL(text(value, "govee.baseURL"));
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw new Error("Invalid Govee origin");
  return url.origin;
}

const limits = { timeoutMs: positive, maxBytes: positive };
const readDomain = section({
  sqliteBusyMs: positive,
  layout: section({ ...limits, command }),
  govee: section({ ...limits, baseURL: goveeOrigin }),
  matter: section({
    endpoint: positive,
    minKelvin: positive,
    maxKelvin: positive,
    maxNodeIdAttempts: positive,
    inventoryFile: fileName,
    otaDirectory: fileName,
    initialRetryMs: positive,
    maxRetryMs: positive,
    probeMs: positive,
  }),
  health: section({
    retentionDays: positive,
    intervalSeconds: positive,
    reportMinimumMs: positive,
    offlineMinimumSeconds: positive,
    offlineIntervals: positive,
    logLimit: positive,
    logMax: positive,
  }),
});
export function parseDomain(source: string) {
  const { layout, ...config } = readDomain(parseJson(source), "domain");
  const { matter, health } = config;
  if (matter.minKelvin >= matter.maxKelvin || matter.initialRetryMs > matter.maxRetryMs)
    throw new Error("Invalid Matter ranges");
  if (
    health.logLimit > health.logMax ||
    health.intervalSeconds < 15 ||
    health.intervalSeconds > 3600 ||
    health.retentionDays > 3650
  )
    throw new Error("Invalid reporter limits");
  const { command, ...bounds } = layout;
  return { ...config, layout: { ...command, ...bounds } };
}
const deployment = new Fields(parseJson(readFileSync(deployFile, "utf8")), "deployment");
const origin = deployment.string("origin");
export const previewHostname = text(deployment.value("previewHostname"), "previewHostname");
const applicationHosts = new Set([previewHostname]);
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
