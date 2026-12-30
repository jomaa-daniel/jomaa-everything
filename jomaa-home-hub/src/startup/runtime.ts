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

function usb(log: Log) {
  try {
    const config = imageSettings();
    const history = fileURLToPath(new URL(config.runStateFile, releaseRoot));
    return new PicoRuns(new ImageCommand(config), config, history);
  } catch {
    log.error("USB Pico imaging setup is unavailable", {});
    return null;
  }
}

function ownerTools() {
  const { envFiles, ghCommand } = settings.secrets;
  const { githubApi: api, repo, workflow, githubTimeoutSeconds, hubPasswordMinLength } = deploySettings;
  const timeoutMs = githubTimeoutSeconds * 1000;
  return {
    workflow: new DeployWorkflow({ api, repo, workflow, timeoutMs }),
    cli: new GitHubCli(ghCommand, timeoutMs),
    files: new EnvFiles(fileURLToPath(releaseRoot), envFiles, hubPasswordMinLength),
  };
}

function storage(life: Lifetime, env: NodeJS.ProcessEnv) {
  const { HEALTH_DB_PATH: path = runtime.healthDatabase, HEALTH_RETENTION_DAYS: days } = env;
  const db = (filename: string) => (path === ":memory:" ? path : join(dirname(path), filename));
  return {
    db,
    health: life.own(new HealthStore(path, days === undefined ? undefined : Number(days))),
    organization: life.own(new Organization(db(runtime.organizationDatabase))),
    accounts: life.own(new Accounts(db(settings.accounts.databaseFile))),
    clicks: life.own(new Clicks(db(settings.prefetch.databaseFile))),
  };
}

/** One lifetime controls the listener, hardware and shared stores for both hostnames. */
export async function run(options: CliOptions, env: NodeJS.ProcessEnv, log: Log, stop: AbortSignal) {
  const { HUB_PASSWORD: password, GOVEE_API_KEY: key = "", GOVEE_BASE_URL: base } = env;
  const config = loadConfig(options.config);
  if (!password) throw new Error("HUB_PASSWORD is not set");
  if (!key && usesDriver(config, Driver.Govee))
    throw new Error("config has Govee devices but GOVEE_API_KEY is not set");
  const life = new Lifetime();
  try {
    const matter = await startMatter(options, log);
    life.defer(() => matter.stop());
    if (stop.aborted) return;
    const { db, health, organization, accounts, clicks } = storage(life, env);
    const hub = Hub.build(config, new GoveeClient(key, base || defaultBaseURL), matter);
    const picos = usb(log),
      secrets = ownerTools();
    const preview = new Api(
      hub,
      matter,
      password,
      accounts,
      clicks,
      log,
      { health, organization, picos, secrets, layoutPath: options.config, cameras: Cameras.load() },
      new Federation(catalog, options.node, env),
    );
    let handle = preview.handle;
    if (options.splitHosts) {
      const { production } = await import("../production/application.js");
      const live = production(
        options,
        life,
        matter,
        picos,
        log,
        password,
        key,
        db,
        health,
        preview.management,
        organization,
        secrets.files,
      );
      handle = splitHosts(live.handle, handle);
    }
    await listen(config.listen, handle, env, life);
    const retention = setInterval(() => {
      for (const store of [accounts, health]) {
        try {
          store.prune();
        } catch (error) {
          log.error("retention failed", { error });
        }
      }
    }, runtime.pruneIntervalMs).unref();
    life.defer(() => {
      clearInterval(retention);
    });
    log.info("hub listening", { addr: config.listen, rooms: config.rooms.length, devices: config.devices.length });
    await new Promise<void>((resolve) => {
      if (stop.aborted) resolve();
      else
        stop.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
    });
    log.info("shutting down", {});
  } finally {
    await life.stop();
  }
}
