import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

function privateFile(path) {
  const file = openSync(path, "r");
  try {
    if ((fstatSync(file).mode & 0o077) !== 0) {
      throw new Error(`${path} must not be readable by other users (chmod 600)`);
    }
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

function token(path, env) {
  if (env.CLOUDFLARE_API_TOKEN) return env.CLOUDFLARE_API_TOKEN;
  try {
    return privateFile(path).trim();
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function hubPassword(path) {
  for (const line of privateFile(path).split("\n")) {
    const match = /^\s*HUB_PASSWORD\s*=\s*(.*?)\s*$/.exec(line);
    if (match) return match[1].replace(/^(["'])(.*)\1$/, "$2");
  }
  throw new Error(`HUB_PASSWORD is missing from ${path}`);
}

export function credentials(directory, config, env) {
  const path = (source) => resolve(directory, source.replace(/^~(?=\/)/, homedir()));
  const password = hubPassword(path(config.hubEnvFile));
  const apiToken = token(path(config.tokenFile), env);
  const environment = { ...env, WRANGLER_SEND_METRICS: "false" };
  if (apiToken !== undefined) environment.CLOUDFLARE_API_TOKEN = apiToken;
  return { environment, secrets: { HUB_PASSWORD: password } };
}

export function withSecretFile(secrets, deploy) {
  const directory = mkdtempSync(join(tmpdir(), "jomaa-health-"));
  try {
    const path = join(directory, "secrets.json");
    writeFileSync(path, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
    return deploy(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
