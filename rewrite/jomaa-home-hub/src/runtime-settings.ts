import { readFileSync } from "node:fs";
import { Fields, parseJson } from "./json.js";

export function readRuntime(value: unknown) {
  const fields = new Fields(value, "runtime");
  const positive = (name: string) => {
    const n = fields.int(name);
    if (n === null || n < 1) throw new Error("Invalid runtime setting " + name);
    return n;
  };
  const path = (name: string) => {
    const p = fields.string(name);
    if (!p || p.split("/").some((x) => !x || x === "..")) throw new Error("Invalid runtime path " + name);
    return p;
  };
  const result = {
    commandTimeoutMs: positive("commandTimeoutMs"),
    commissionTimeoutMs: positive("commissionTimeoutMs"),
    requestTimeoutMs: positive("requestTimeoutMs"),
    headersTimeoutMs: positive("headersTimeoutMs"),
    closeTimeoutMs: positive("closeTimeoutMs"),
    pruneIntervalMs: positive("pruneIntervalMs"),
    bodyBytes: positive("bodyBytes"),
    reportBytes: positive("reportBytes"),
    reportRetrySeconds: positive("reportRetrySeconds"),
    loginFailures: positive("loginFailures"),
    globalFailures: positive("globalFailures"),
    loginWindowMs: positive("loginWindowMs"),
    limiterClients: positive("limiterClients"),
    healthDatabase: path("healthDatabase"),
    organizationDatabase: path("organizationDatabase"),
    layout: path("layout"),
    fabric: path("fabric"),
  };
  fields.only(...Object.keys(result));
  if (result.headersTimeoutMs > result.requestTimeoutMs) throw new Error("Headers exceed request timeout");
  return Object.freeze(result);
}
export const runtime = readRuntime(parseJson(readFileSync(new URL("../config/runtime.json", import.meta.url), "utf8")));
