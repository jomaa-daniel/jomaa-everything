import { checkRequest } from "../request-body.js";
import type { EnvFiles } from "../secrets.js";
import { HttpError, readBody, requireService } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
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
  #confirm({ req, res }: RequestContext, body: Fields) {
    this.sessions.confirmOwner(req, res, body.string("password") ?? "");
    return () => {
      checkRequest(req);
    };
  }
  async #deployment() {
    const { cli, workflow } = this.#admin;
    const login = await cli.token();
    if ("token" in login) return { workflow, token: login.token };
    this.log.warn("redeploy unavailable", { reason: login.unavailable });
    throw new HttpError(409, "redeploy is unavailable: " + login.unavailable);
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
    admin.post("/reveal", async (context) => {
      const { files } = this.#admin;
      const body = (await readBody(context.req)).exact("file", "key", "password");
      const check = this.#confirm(context, body);
      const file = body.string("file") ?? "",
        key = body.string("key") ?? "";
      const value = await files.reveal(file, key);
      check();
      this.log.info("secret revealed", { file, key });
      return { value };
    });
    admin.put("", async (context) => {
      const { files } = this.#admin;
      const body = (await readBody(context.req)).exact("file", "changes", "password");
      const edits = body.value("changes");
      if (!Array.isArray(edits)) throw new HttpError(400, "changes must be a list");
      const changes = edits.map(envEdit);
      const check = this.#confirm(context, body);
      const file = body.string("file") ?? "";
      await files.save(file, changes, check);
      this.log.info("secrets saved", { file, keys: changes.map((change) => change.key) });
      return { files: await files.list() };
    });
    admin.post(
      "/redeploy",
      async (context) => {
        const check = this.#confirm(context, (await readBody(context.req)).exact("password"));
        const { workflow, token } = await this.#deployment();
        const run = await workflow.rerunLatest(token, check);
        this.log.info("redeploy requested", { run: run.id, attempt: run.attempt });
        return run;
      },
      202,
    );
    admin.get("/redeploy/{runId}", async ({ params: [value] }) => {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id < 1 || String(id) !== value) throw new HttpError(400, "invalid run ID");
      const { workflow, token } = await this.#deployment();
      return workflow.run(token, id);
    });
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
