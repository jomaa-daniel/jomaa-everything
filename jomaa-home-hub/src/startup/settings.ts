import { isAbsolute } from "node:path";
import { parseJson } from "../json.js";
import { section, positive, text, repositoryPath, fileName } from "./schema.js";

function absolute(raw: unknown, path: string) {
  const value = text(raw, path);
  if (!isAbsolute(value)) throw new Error(path + " must be an absolute path");
  return value;
}
function envFiles(raw: unknown, path: string) {
  if (!Array.isArray(raw) || !raw.length) throw new Error(path + " must list at least one file");

  const files = raw.map((file: unknown) => repositoryPath(file, path));
  if (new Set(files).size !== files.length) throw new Error(path + " must not repeat a file");
  return files;
}

const passwordRange = section({ min: positive, max: positive });
function passwordLength(raw: unknown, path: string) {
  const range = passwordRange(raw, path);
  if (range.max < range.min)
    throw new Error("accounts.passwordLength.max must be at least accounts.passwordLength.min");
  return range;
}

const readSettings = section({
  cameraConfigFile: repositoryPath,
  cameraMonitoringConfigFile: repositoryPath,
  accounts: section({
    databaseFile: fileName,
    sessionLifetimeDays: positive,
    sessionsPerAccount: positive,
    inviteLifetimeDays: positive,
    inviteChartDays: positive,
    passwordLength,
  }),
  prefetch: section({ databaseFile: fileName, concurrency: positive }),
  secrets: section({
    envFiles,
    ghCommand: absolute,
    deployConfig: repositoryPath,
    redeployPollSeconds: positive,
  }),
  i2c: section({
    maxDataBytes: positive,
    maxRequestBytes: positive,
    historyLimit: positive,
    liveRows: positive,
    keepaliveSeconds: positive,
    reconnectMilliseconds: positive,
    maxLiveClients: positive,
  }),
  health: section({
    refreshSeconds: positive,
    historyLimit: positive,
    discoveryRefreshSeconds: positive,
    goveeStatusCacheSeconds: positive,
    goveeStatusConcurrency: positive,
    goveeStatusTimeoutSeconds: positive,
  }),
});
const deployment = section(
  {
    repo: text,
    nodesFile: repositoryPath,
    github: section({ api: text, workflow: text, timeoutSeconds: positive }, true),
    hubPasswordMinLength: positive,
    hstsMaxAgeSeconds: positive,
  },
  true,
);

export function parseSettings(source: string) {
  const config = readSettings(parseJson(source), "settings.json");
  const { maxRequestBytes, maxDataBytes } = config.i2c;
  if (maxRequestBytes <= 2 * maxDataBytes) throw new Error("i2c.maxRequestBytes must exceed twice i2c.maxDataBytes");
  return config;
}
export function parseDeploySettings(source: string) {
  const { github, repo, ...config } = deployment(parseJson(source), "deployment config.json");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("deployment config.json repo must be OWNER/REPOSITORY");
  const { api: githubApi, timeoutSeconds: githubTimeoutSeconds, workflow } = github;
  return { repo, ...config, workflow, githubApi, githubTimeoutSeconds };
}
