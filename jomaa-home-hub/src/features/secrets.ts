import type { EnvFiles } from "../secrets.js";
import { HttpError, writeJSON, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { Fields } from "../json.js";
import { type Log } from "../log.js";
import { settings } from "../settings.js";
import { type EnvChange } from "../envfile.js";
import { type DeployWorkflow, type GitHubCli } from "../redeploy.js";
import { type Sessions } from "../access/sessions.js";

export interface SecretsAdmin {
  files: EnvFiles;
  workflow: DeployWorkflow;
  /** The source of the token that reruns the workflow. */
  cli: GitHubCli;
}

export class SecretsRoutes {
  constructor(
    private readonly sessions: Sessions,
    private readonly secrets: SecretsAdmin | null,
    private readonly log: Log,
  ) {}

  register(routes: Router) {
    routes.get("/api/secrets", Entry.Owner, (context) => this.#secretsList(context));
    routes.post("/api/secrets/reveal", Entry.Owner, (context) => this.#secretsReveal(context));
    routes.put("/api/secrets", Entry.Owner, (context) => this.#secretsSave(context));
    routes.post("/api/secrets/redeploy", Entry.Owner, (context) => this.#redeploy(context));
    routes.get("/api/secrets/redeploy/{runId}", Entry.Owner, (context) => this.#redeployStatus(context));
  }

  #secretsAdmin(): SecretsAdmin {
    if (!this.secrets) throw new HttpError(503, "Secrets are unavailable");
    return this.secrets;
  }

  async #secretsList({ res }: RequestContext): Promise<void> {
    const { files, cli } = this.#secretsAdmin();
    const [listed, token] = await Promise.all([files.list(), cli.token()]);
    writeJSON(res, 200, {
      files: listed,
      redeploy: {
        available: "token" in token,
        unavailable: "unavailable" in token ? token.unavailable : null,
        pollSeconds: settings.secrets.redeployPollSeconds,
      },
    });
  }

  async #secretsReveal({ req, res }: RequestContext): Promise<void> {
    const { files } = this.#secretsAdmin();
    const body = (await readBody(req)).only("file", "key", "password").required("file", "key", "password");
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    const file = body.string("file") ?? "";
    const key = body.string("key") ?? "";
    const value = await files.reveal(file, key);
    this.log.info("secret revealed", { file, key });
    writeJSON(res, 200, { value });
  }

  async #secretsSave({ req, res }: RequestContext): Promise<void> {
    const { files } = this.#secretsAdmin();
    const body = (await readBody(req)).only("file", "changes", "password").required("file", "changes", "password");
    if (!Array.isArray(body.value("changes"))) throw new HttpError(400, "changes must be a list");
    const changes = body.list("changes").map((item, index): EnvChange => {
      const change = new Fields(item, `changes[${index}]`).only("key", "value", "delete").required("key");
      const key = change.string("key") ?? "";
      if (change.has("delete")) {
        if (change.bool("delete") !== true || change.has("value"))
          throw new HttpError(400, `changes[${index}] must be {key, value} or {key, delete: true}`);
        return { key, delete: true };
      }
      const value = change.required("value").string("value");
      if (value === null) throw new HttpError(400, `changes[${index}] value must be a string`);
      return { key, value };
    });
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    const file = body.string("file") ?? "";
    await files.save(file, changes);
    this.log.info("secrets saved", { file, keys: changes.map((change) => change.key) });
    writeJSON(res, 200, { files: await files.list() });
  }

  async #redeployToken(): Promise<{ token: string; workflow: DeployWorkflow }> {
    const { cli, workflow } = this.#secretsAdmin();
    const token = await cli.token();
    if ("unavailable" in token) {
      this.log.warn("redeploy unavailable", { reason: token.unavailable });
      throw new HttpError(409, `redeploy is unavailable: ${token.unavailable}`);
    }
    return { token: token.token, workflow };
  }

  async #redeploy({ req, res }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("password").required("password");
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    const { token, workflow } = await this.#redeployToken();
    const run = await workflow.rerunLatest(token);
    this.log.info("redeploy requested", { run: run.id, attempt: run.attempt });
    writeJSON(res, 202, run);
  }

  async #redeployStatus({ res, params }: RequestContext): Promise<void> {
    const raw = params[0] ?? "";
    const id = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) throw new HttpError(400, "invalid run ID");
    const { token, workflow } = await this.#redeployToken();
    writeJSON(res, 200, await workflow.run(token, id));
  }
}
