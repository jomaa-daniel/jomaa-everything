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
    if (this.secrets) return this.secrets;
    throw new HttpError(503, "Secrets are unavailable");
  }

  async #secretsList({ res }: RequestContext): Promise<void> {
    const { files, cli } = this.#secretsAdmin();
    const [entries, access] = await Promise.all([files.list(), cli.token()]);
    const issue = "unavailable" in access ? access.unavailable : null;
    const redeploy = {
      pollSeconds: settings.secrets.redeployPollSeconds,
      available: issue === null,
      unavailable: issue,
    };
    writeJSON(res, 200, { files: entries, redeploy });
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
    const changes = body.list("changes").map(envEdit);
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    const file = body.string("file") ?? "";
    await files.save(file, changes);
    this.log.info("secrets saved", { file, keys: changes.map((change) => change.key) });
    writeJSON(res, 200, { files: await files.list() });
  }

  async #withWorkflow<T>(request: (workflow: DeployWorkflow, token: string) => Promise<T>) {
    const { cli, workflow } = this.#secretsAdmin();
    const login = await cli.token();
    if ("token" in login) return request(workflow, login.token);
    this.log.warn("redeploy unavailable", { reason: login.unavailable });
    throw new HttpError(409, "redeploy is unavailable: " + login.unavailable);
  }
  async #redeploy({ req, res }: RequestContext) {
    const body = (await readBody(req)).exact("password");
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    const run = await this.#withWorkflow((workflow, token) => workflow.rerunLatest(token));
    this.log.info("redeploy requested", { run: run.id, attempt: run.attempt });
    writeJSON(res, 202, run);
  }
  async #redeployStatus({ res, params: [value = ""] }: RequestContext) {
    const runID = Number(value);
    if (!Number.isSafeInteger(runID) || runID < 1 || String(runID) !== value)
      throw new HttpError(400, "invalid run ID");
    const status = await this.#withWorkflow((workflow, token) => workflow.run(token, runID));
    writeJSON(res, 200, status);
  }
}

function envEdit(input: unknown, index: number): EnvChange {
  const at = `changes[${index}]`;
  const edit = new Fields(input, at).only("key", "delete", "value").required("key");
  const key = edit.string("key") ?? "";
  if (!edit.has("delete")) {
    const value = edit.required("value").string("value");
    if (value !== null) return { key, value };
    throw new HttpError(400, at + " value must be a string");
  }
  if (!edit.has("value") && edit.bool("delete") === true) return { key, delete: true };
  throw new HttpError(400, at + " must be {key, value} or {key, delete: true}");
}
