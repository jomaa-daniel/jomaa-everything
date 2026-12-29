import { checkRequest } from "../request-body.js";
import type { EnvFiles } from "../secrets.js";
import { HttpError, readBody, requireService } from "../http/message.js";
import { Entry, type Router } from "../http/router.js";
import { Fields } from "../json.js";
import { type Log } from "../log.js";
import { settings } from "../settings.js";
import { type EnvChange } from "../envfile.js";
import { type DeployWorkflow, type GitHubCli } from "../redeploy.js";
import { type Sessions } from "../access/sessions.js";

export interface SecretsAdmin {
  files: Pick<EnvFiles, "list" | "reveal" | "save">;
  workflow: Pick<DeployWorkflow, "rerunLatest" | "run">;
  /** The source of the token that reruns the workflow. */
  cli: Pick<GitHubCli, "token">;
}

export class SecretsRoutes {
  constructor(
    private readonly sessions: Pick<Sessions, "confirmOwner">,
    private readonly secrets: SecretsAdmin | null,
    private readonly log: Pick<Log, "info" | "warn">,
  ) {}

  get #admin() {
    return requireService(this.secrets, "Secrets are unavailable");
  }
  register(router: Router) {
    const admin = router.json(Entry.Owner, "/api/secrets");
    admin.get("", async () => {
      const { files, cli } = this.#admin;
      const [entries, access] = await Promise.all([files.list(), cli.token()]);
      const unavailable = "unavailable" in access ? access.unavailable : null;
      return {
        files: entries,
        redeploy: { pollSeconds: settings.secrets.redeployPollSeconds, available: unavailable === null, unavailable },
      };
    });
    admin.post("/reveal", async ({ req, res }) => {
      const { files } = this.#admin;
      const body = (await readBody(req)).exact("file", "key", "password");
      this.sessions.confirmOwner(req, res, body.string("password") ?? "");
      const file = body.string("file") ?? "",
        key = body.string("key") ?? "";
      const value = await files.reveal(file, key);
      checkRequest(req);
      this.log.info("secret revealed", { file, key });
      return { value };
    });
    admin.put("", async ({ req, res }) => {
      const { files } = this.#admin;
      const body = (await readBody(req)).exact("file", "changes", "password");
      const edits = body.value("changes");
      if (!Array.isArray(edits)) throw new HttpError(400, "changes must be a list");
      const changes = edits.map(envEdit);
      this.sessions.confirmOwner(req, res, body.string("password") ?? "");
      const file = body.string("file") ?? "";
      await files.save(file, changes, checkRequest.bind(undefined, req));
      this.log.info("secrets saved", { file, keys: changes.map((change) => change.key) });
      return { files: await files.list() };
    });
    admin.post(
      "/redeploy",
      async ({ req, res }) => {
        const body = (await readBody(req)).exact("password");
        this.sessions.confirmOwner(req, res, body.string("password") ?? "");
        const run = await this.#withWorkflow((workflow, token) =>
          workflow.rerunLatest(token, checkRequest.bind(undefined, req)),
        );
        this.log.info("redeploy requested", { run: run.id, attempt: run.attempt });
        return run;
      },
      202,
    );
    admin.get("/redeploy/{runId}", ({ params: [value = ""] }) => {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id < 1 || String(id) !== value) throw new HttpError(400, "invalid run ID");
      return this.#withWorkflow((workflow, token) => workflow.run(token, id));
    });
  }
  async #withWorkflow<T>(request: (workflow: SecretsAdmin["workflow"], token: string) => Promise<T>) {
    const { cli, workflow } = this.#admin;
    const login = await cli.token();
    if ("token" in login) return request(workflow, login.token);
    this.log.warn("redeploy unavailable", { reason: login.unavailable });
    throw new HttpError(409, "redeploy is unavailable: " + login.unavailable);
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
