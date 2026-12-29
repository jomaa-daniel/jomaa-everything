import { workflowRun, RunState, type WorkflowRun } from "./secrets/workflow.js";
export type { WorkflowRun } from "./secrets/workflow.js";
import { basename } from "node:path";
export { GitHubCli, type CliToken } from "./secrets/cli.js";
import { Fields, isObject, JsonShapeError, parseJson } from "./json.js";
import { SecretsError } from "./secrets.js";

/** The branch the receiver deploys from. */
export const deployBranch = "main";

export interface WorkflowOptions {
  /** GitHub API base URL. */
  api: string;
  /** OWNER/REPOSITORY. */
  repo: string;
  /** Repository path of the workflow file. */
  workflow: string;
  timeoutMs: number;
}

class InvalidWorkflow extends SecretsError {
  constructor(message: string) {
    super(502, message);
  }
  override response() {
    return { ...super.response(), retryable: false };
  }
}

function githubResponse<T>(read: () => T): T {
  try {
    return read();
  } catch (cause) {
    if (!(cause instanceof JsonShapeError)) throw cause;
    throw new InvalidWorkflow("GitHub sent an unexpected answer: " + cause.message);
  }
}

function githubRun(raw: unknown): WorkflowRun {
  const run = new Fields(raw, "workflow run").required("id", "html_url", "run_attempt", "status");
  return workflowRun({
    id: run.value("id"),
    url: run.value("html_url"),
    attempt: run.value("run_attempt"),
    status: run.value("status"),
    conclusion: run.value("conclusion"),
  });
}

function githubError(status: number, raw: string, token: string) {
  let message = "GitHub answered HTTP " + String(status);
  const refusal = () =>
    status >= 400 && status < 500 && ![408, 425, 429].includes(status)
      ? new InvalidWorkflow(message)
      : new SecretsError(502, message);
  try {
    const parsed = parseJson(raw);
    if (isObject(parsed) && typeof parsed["message"] === "string" && !parsed["message"].includes(token))
      message += ": " + parsed["message"];
  } catch {
    return refusal();
  }
  return refusal();
}

class Actions {
  readonly #url: string;
  constructor(private readonly options: WorkflowOptions) {
    const repo = options.repo.split("/").map(encodeURIComponent).join("/");
    this.#url = options.api + "/repos/" + repo + "/actions";
  }
  async #send(token: string, path: string, init: RequestInit) {
    const headers = { Accept: "application/vnd.github+json", Authorization: "Bearer " + token };
    let response: Response, raw: string;
    try {
      response = await fetch(this.#url + path, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.options.timeoutMs),
        redirect: "error",
      });
      raw = await response.text();
    } catch {
      throw new SecretsError(504, "GitHub did not answer");
    }
    if (!response.ok) throw githubError(response.status, raw, token);
    return raw ? githubResponse(() => parseJson(raw)) : null;
  }
  async latest(token: string) {
    const query = new URLSearchParams({ branch: deployBranch, event: "push", per_page: "1" });
    const workflow = encodeURIComponent(basename(this.options.workflow));
    const result = await this.#send(token, `/workflows/${workflow}/runs?${query.toString()}`, {});
    return githubResponse(() => {
      const [entry] = new Fields(result, "workflow runs").list("workflow_runs");
      if (entry === undefined) throw new SecretsError(404, `no push run of the deploy workflow on ${deployBranch} yet`);
      return githubRun(entry);
    });
  }
  retry(token: string, id: number) {
    return this.#send(token, `/runs/${id}/rerun`, { method: "POST" });
  }
  async status(token: string, id: number) {
    const result = await this.#send(token, `/runs/${id}`, {});
    return githubResponse(() => {
      const run = githubRun(result);
      if (run.id !== id) throw new JsonShapeError("unexpected workflow run id");
      return run;
    });
  }
}

export class DeployWorkflow {
  readonly #actions: Actions;
  constructor(options: WorkflowOptions) {
    this.#actions = new Actions(options);
  }
  async rerunLatest(token: string, check: () => void): Promise<WorkflowRun> {
    check();
    const previous = await this.#actions.latest(token);
    if (!Number.isSafeInteger(previous.attempt + 1)) throw new SecretsError(502, "Invalid next workflow attempt");
    check();
    await this.#actions.retry(token, previous.id);
    const { url, id, attempt } = previous;
    return { url, id, attempt: attempt + 1, status: RunState.Queued, conclusion: null };
  }
  run(token: string, id: number) {
    return this.#actions.status(token, id);
  }
}
