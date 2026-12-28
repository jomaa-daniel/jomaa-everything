import { isAbsolute } from "node:path";
import { parseJson } from "../json.js";
import { section, positive, text } from "./schema.js";

export interface AccountSettings {
  databaseFile: string;
  sessionLifetimeDays: number;
  sessionsPerAccount: number;
  inviteLifetimeDays: number;
  inviteChartDays: number;
  passwordLength: { min: number; max: number };
}

export interface SecretSettings {
  /** Editable environment files, relative to the release root. */
  envFiles: string[];
  /** Absolute path of the GitHub CLI whose login's token reruns the deploy workflow. */
  ghCommand: string;
  /** The deployment settings file, relative to the release root. */
  deployConfig: string;
  redeployPollSeconds: number;
}

/** Link prefetching on the hub's pages. */
export interface PrefetchSettings {
  /** SQLite file for page click counts, beside the health database. */
  databaseFile: string;
  /** Prefetch requests a page keeps in flight at once. */
  concurrency: number;
}

export interface Settings {
  cameraConfigFile: string;
  cameraMonitoringConfigFile: string;
  accounts: AccountSettings;
  prefetch: PrefetchSettings;
  secrets: SecretSettings;
  i2c: I2CSettings;
  health: {
    refreshSeconds: number;
    historyLimit: number;
    discoveryRefreshSeconds: number;
    goveeStatusCacheSeconds: number;
    goveeStatusConcurrency: number;
    goveeStatusTimeoutSeconds: number;
  };
}

export interface I2CSettings {
  maxDataBytes: number;
  maxRequestBytes: number;
  historyLimit: number;
  liveRows: number;
  keepaliveSeconds: number;
  reconnectMilliseconds: number;
  maxLiveClients: number;
}

export interface DeploySettings {
  nodesFile: string;
  repo: string;
  workflow: string;
  githubApi: string;
  githubTimeoutSeconds: number;
  hubPasswordMinLength: number;
  hstsMaxAgeSeconds: number;
}

function repositoryPath(raw: unknown, path: string) {
  const name = text(raw, path);
  const parts = name.split("/");
  if (isAbsolute(name) || parts.includes("..") || parts.includes(""))
    throw new Error(path + " must be a path inside the repository");
  return name;
}
function file(raw: unknown, path: string) {
  const value = repositoryPath(raw, path);
  if (value.includes("/") || value === ".") throw new Error(path + " must be a file name");
  return value;
}
function absolute(raw: unknown, path: string) {
  const value = text(raw, path);
  if (!isAbsolute(value)) throw new Error(path + " must be an absolute path");
  return value;
}
function envFiles(raw: unknown, path: string) {
  if (!Array.isArray(raw) || !raw.length) throw new Error(path + " must list at least one file");
  const files = new Set<string>();
  for (const value of raw) {
    const file = repositoryPath(value, path);
    if (files.has(file)) throw new Error(path + " must not repeat a file");
    files.add(file);
  }
  return [...files];
}

const readSettings = section<Settings>({
  cameraConfigFile: repositoryPath,
  cameraMonitoringConfigFile: repositoryPath,
  accounts: section<AccountSettings>({
    databaseFile: file,
    sessionLifetimeDays: positive,
    sessionsPerAccount: positive,
    inviteLifetimeDays: positive,
    inviteChartDays: positive,
    passwordLength: section({ min: positive, max: positive }),
  }),
  prefetch: section<PrefetchSettings>({ databaseFile: file, concurrency: positive }),
  secrets: section<SecretSettings>({
    envFiles,
    ghCommand: absolute,
    deployConfig: repositoryPath,
    redeployPollSeconds: positive,
  }),
  i2c: section<I2CSettings>({
    maxDataBytes: positive,
    maxRequestBytes: positive,
    historyLimit: positive,
    liveRows: positive,
    keepaliveSeconds: positive,
    reconnectMilliseconds: positive,
    maxLiveClients: positive,
  }),
  health: section<Settings["health"]>({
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

export function parseSettings(source: string): Settings {
  const config = readSettings(parseJson(source), "settings.json");
  const { min, max } = config.accounts.passwordLength;
  if (min > max) throw new Error("accounts.passwordLength.max must be at least accounts.passwordLength.min");
  const { maxRequestBytes, maxDataBytes } = config.i2c;
  if (maxRequestBytes <= 2 * maxDataBytes) throw new Error("i2c.maxRequestBytes must exceed twice i2c.maxDataBytes");
  return config;
}
export function parseDeploySettings(source: string): DeploySettings {
  const { github, ...rest } = deployment(parseJson(source), "deployment config.json");
  if (!/^[\w.-]+\/[\w.-]+$/.test(rest.repo)) throw new Error("deployment config.json repo must be OWNER/REPOSITORY");
  return { ...rest, workflow: github.workflow, githubApi: github.api, githubTimeoutSeconds: github.timeoutSeconds };
}
