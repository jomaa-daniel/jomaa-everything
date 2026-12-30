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
  const { layout, matter, health, ...common } = readDomain(parseJson(source), "domain");
  const thermal = matter.minKelvin < matter.maxKelvin;
  const retry = matter.initialRetryMs <= matter.maxRetryMs;
  if (!thermal || !retry) throw new Error("Invalid Matter ranges");
  const validPeriod = health.intervalSeconds >= 15 && health.intervalSeconds <= 3600;
  if (!validPeriod || health.retentionDays > 3650 || health.logLimit > health.logMax)
    throw new Error("Invalid reporter limits");
  return {
    ...common,
    health,
    matter,
    layout: { ...layout.command, maxBytes: layout.maxBytes, timeoutMs: layout.timeoutMs },
  };
}

function readDeployment(source: string) {
  const deployment = new Fields(parseJson(source), "deployment");
  const origin = deployment.string("origin");
  const preview = text(deployment.value("previewHostname"), "previewHostname");
  const hosts = new Set([preview]);
  for (const raw of deployment.list("routes")) {
    const route = new Fields(raw, "route");
    const name = route.string("hostname");
    if (!name) throw new Error("Missing route hostname");
    const pattern = route.string("path");
    if (pattern) {
      const match = new RegExp(pattern);
      if (match.test("/") && match.test("/home")) hosts.add(name.toLowerCase());
    }
  }
  const { port } = new URL(origin ?? "");
  if (!port) throw new Error("Missing deployment port");
  return { hosts, preview, listen: ":" + port };
}

const { hosts, preview, listen } = readDeployment(readFileSync(deployFile, "utf8"));
export const previewHostname = preview;
export const domain = { ...parseDomain(readFileSync(domainFile, "utf8")), listen };
export function landingPage(host: string | undefined) {
  const name = host?.split(":", 1)[0]?.toLowerCase();
  return name && hosts.has(name) ? "/home" : "/manage";
}
