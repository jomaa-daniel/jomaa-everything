import { splitHosts } from "./hosts.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Api } from "../api.js";
import { Accounts } from "../accounts.js";
import { Cameras } from "../cameras.js";
import type { CliOptions } from "../cli.js";
import { Clicks } from "../clicks.js";
import { loadConfig, usesDriver } from "../config.js";
import { Driver } from "../lights/protocol.js";
import { Federation } from "../federation.js";
import { GoveeClient, defaultBaseURL } from "../govee.js";
import { HealthStore } from "../health/store.js";
import { Hub } from "../hub.js";
import type { Log } from "../log.js";
import { catalog } from "../nodes.js";
import { Organization } from "../organization.js";
import { ImageCommand, imageSettings, PicoRuns } from "../picos.js";
import { DeployWorkflow, GitHubCli } from "../redeploy.js";
import { EnvFiles } from "../secrets.js";
import { deploySettings, releaseRoot, settings } from "../settings.js";
import { runtime } from "../runtime-settings.js";
import { Lifetime } from "./lifetime.js";
import { listen } from "./listen.js";
import { startMatter } from "./matter.js";

function imaging(log: Log) {
  try {
    const options = imageSettings();
    return new PicoRuns(new ImageCommand(options), options, fileURLToPath(new URL(options.runStateFile, releaseRoot)));
  } catch {
    log.error("USB Pico imaging setup is unavailable", {});
    return null;
  }
}

function secrets() {
  const timeoutMs = deploySettings.githubTimeoutSeconds * 1000;
  return {
    files: new EnvFiles(fileURLToPath(releaseRoot), settings.secrets.envFiles, deploySettings.hubPasswordMinLength),
    cli: new GitHubCli(settings.secrets.ghCommand, timeoutMs),
    workflow: new DeployWorkflow({
      api: deploySettings.githubApi,
      repo: deploySettings.repo,
      workflow: deploySettings.workflow,
      timeoutMs,
    }),
  };
}

function maintenance(log: Log, health: HealthStore, accounts: Accounts, life: Lifetime) {
  const timer = setInterval(() => {
    for (const store of [health, accounts]) {
      try {
        store.prune();
      } catch (error) {
        log.error("retention failed", { error });
      }
    }
  }, runtime.pruneIntervalMs);
  timer.unref();
  life.defer(() => {
    clearInterval(timer);
  });
}

export async function run(options: CliOptions, env: NodeJS.ProcessEnv, log: Log, stop: AbortSignal) {
  const cfg = loadConfig(options.config);
  const password = env["HUB_PASSWORD"];
  if (!password) throw new Error("HUB_PASSWORD is not set");
  const key = env["GOVEE_API_KEY"] ?? "";
  if (usesDriver(cfg, Driver.Govee) && !key) throw new Error("config has Govee devices but GOVEE_API_KEY is not set");
  const healthPath = env["HEALTH_DB_PATH"] ?? runtime.healthDatabase;
  const adjacent = (name: string) => (healthPath === ":memory:" ? healthPath : join(dirname(healthPath), name));
  const life = new Lifetime();
  try {
    const matter = await startMatter(options, log);
    life.defer(() => matter.stop());
    if (stop.aborted) return;
    const govee = new GoveeClient(key, env["GOVEE_BASE_URL"] || defaultBaseURL);
    const retention = env["HEALTH_RETENTION_DAYS"];
    const health = life.own(new HealthStore(healthPath, retention === undefined ? undefined : Number(retention)));
    const organization = life.own(new Organization(adjacent(runtime.organizationDatabase)));
    const accounts = life.own(new Accounts(adjacent(settings.accounts.databaseFile)));
    const clicks = life.own(new Clicks(adjacent(settings.prefetch.databaseFile)));
    const hub = Hub.build(cfg, govee, matter);
    const images = imaging(log);
    const admin = secrets();
    const api = new Api(
      hub,
      matter,
      password,
      accounts,
      clicks,
      log,
      {
        cameras: Cameras.load(),
        health,
        organization,
        layoutPath: options.config,
        picos: images,
        secrets: admin,
      },
      new Federation(catalog, options.node, env),
    );
    let handle = api.handle;
    if (options.splitHosts) {
      const { production } = await import("../production/application.js");
      const live = production(
        options,
        life,
        matter,
        images,
        log,
        password,
        key,
        adjacent,
        health,
        api.management,
        organization,
        admin.files,
      );
      handle = splitHosts(live.handle, api.handle);
    }
    await listen(cfg.listen, handle, env, life);
    maintenance(log, health, accounts, life);
    log.info("hub listening", { addr: cfg.listen, devices: cfg.devices.length, rooms: cfg.rooms.length });
    await untilStopped(stop);
    log.info("shutting down", {});
  } finally {
    await life.stop();
  }
}

function untilStopped(signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
}
