import { readFileSync } from "node:fs";
import { parseJson } from "./json.js";
import { positive, repositoryPath, section } from "./startup/schema.js";

const readLimits = section({
  commandTimeoutMs: positive,
  commissionTimeoutMs: positive,
  requestTimeoutMs: positive,
  headersTimeoutMs: positive,
  closeTimeoutMs: positive,
  pruneIntervalMs: positive,
  bodyBytes: positive,
  reportBytes: positive,
  reportRetrySeconds: positive,
  loginFailures: positive,
  globalFailures: positive,
  loginWindowMs: positive,
  limiterClients: positive,
  healthDatabase: repositoryPath,
  organizationDatabase: repositoryPath,
  layout: repositoryPath,
  fabric: repositoryPath,
});

export function readRuntime(value: unknown) {
  const result = readLimits(value, "runtime");
  if (result.headersTimeoutMs > result.requestTimeoutMs) throw new Error("Headers exceed request timeout");
  return Object.freeze(result);
}
export const runtime = readRuntime(parseJson(readFileSync(new URL("../config/runtime.json", import.meta.url), "utf8")));
