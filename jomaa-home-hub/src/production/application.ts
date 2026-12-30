import type { LayoutRequests } from "../http/layout.js";
import type { LayoutChanges } from "../layout/changes.js";
import { Api } from "./api.js";
import { Cameras } from "./cameras.js";
import { Federation } from "./federation.js";
import { catalog } from "./nodes.js";
import { loadConfig } from "./config.js";
import { GoveeClient, defaultBaseURL } from "./govee.js";
import { Hub } from "./hub.js";
import type { HealthStore } from "../health/store.js";
import type { Organization } from "../organization.js";
import { Accounts } from "./accounts.js";
import { Clicks } from "./clicks.js";
import { deploySettings, settings } from "./settings.js";
import type { SecretsAdmin } from "./api.js";
import { DeployWorkflow, GitHubCli } from "./redeploy.js";

import type { PicoRuns } from "../picos.js";
import type { MatterAdmin, MatterNodes } from "./matter/nodes.js";
import type { Log } from "./log.js";
import type { Lifetime } from "../startup/lifetime.js";
import type { CliOptions } from "../cli.js";

export function production(
  cliOptions: CliOptions,
  life: Lifetime,
  matter: MatterAdmin & MatterNodes,
  images: PicoRuns | null,
  log: Log,
  password: string,
  goveeKey: string,
  besideHealth: (name: string) => string,
  health: HealthStore,
  management: LayoutRequests & Pick<LayoutChanges, "attach">,
  organization: Organization,
  files: SecretsAdmin["files"],
) {
  const cfg = loadConfig(cliOptions.config);
  const govee = new GoveeClient(goveeKey, process.env["GOVEE_BASE_URL"] || defaultBaseURL);
  const people = life.own(new Accounts(besideHealth(settings.accounts.databaseFile)));
  const followed = life.own(new Clicks(besideHealth(settings.prefetch.databaseFile)));
  const hub = Hub.build(cfg, govee, matter);
  const federation = new Federation(catalog, cliOptions.node);
  const api = new Api(
    hub,
    matter,
    password,
    people,
    followed,
    log,
    {
      cameras: Cameras.load(),
      health,
      management,
      organization,
      secrets: {
        files,
        workflow: new DeployWorkflow({
          api: deploySettings.githubApi,
          repo: deploySettings.repo,
          workflow: deploySettings.workflow,
          timeoutMs: deploySettings.githubTimeoutSeconds * 1000,
        }),
        cli: new GitHubCli(settings.secrets.ghCommand, deploySettings.githubTimeoutSeconds * 1000),
      },
      picos: images,
    },
    federation,
  );
  management.attach(hub);
  return api;
}
