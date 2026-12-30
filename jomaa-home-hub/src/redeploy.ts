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
  try {
    const body = parseJson(raw);
    const detail = isObject(body) && body["message"];
    if (typeof detail === "string" && !detail.includes(token)) message += ": " + detail;
  } catch {
    // A non-JSON error body is private to GitHub.
  }
  const permanent = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
  return permanent ? new InvalidWorkflow(message) : new SecretsError(502, message);
}

export class DeployWorkflow {
  readonly #actions: string;
  readonly #latest: string;
  constructor(private readonly options: WorkflowOptions) {
    const repo = options.repo.split("/").map(encodeURIComponent).join("/");
    this.#actions = options.api + "/repos/" + repo + "/actions";
    const query = new URLSearchParams({ branch: deployBranch, event: "push", per_page: "1" });
    this.#latest = "/workflows/" + encodeURIComponent(basename(options.workflow)) + "/runs?" + query.toString();
  }

  async #request<T>(token: string, path: string, decode: (raw: unknown) => T, init: RequestInit = {}): Promise<T> {
    let response: Response, raw: string;
    try {
      response = await fetch(this.#actions + path, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs),
        headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token },
      });
      raw = await response.text();
    } catch {
      throw new SecretsError(504, "GitHub did not answer");
    }
    if (!response.ok) throw githubError(response.status, raw, token);
    try {
      return decode(raw ? parseJson(raw) : null);
    } catch (error) {
      if (error instanceof JsonShapeError)
        throw new InvalidWorkflow("GitHub sent an unexpected answer: " + error.message);
      throw error;
    }
  }

  async rerunLatest(token: string, check: () => void): Promise<WorkflowRun> {
    check();
    const { id, url, attempt } = await this.#request(token, this.#latest, (raw) => {
      const [latest] = new Fields(raw, "workflow runs").list("workflow_runs");
      if (latest === undefined)
        throw new SecretsError(404, `no push run of the deploy workflow on ${deployBranch} yet`);
      return githubRun(latest);
    });
    if (!Number.isSafeInteger(attempt + 1)) throw new SecretsError(502, "Invalid next workflow attempt");
    check();
    await this.#request(token, `/runs/${id}/rerun`, () => undefined, { method: "POST" });
    return { id, url, attempt: attempt + 1, status: RunState.Queued, conclusion: null };
  }
  run(token: string, id: number) {
    return this.#request(token, `/runs/${id}`, (raw) => {
      const run = githubRun(raw);
      if (run.id !== id) throw new JsonShapeError("unexpected workflow run id");
      return run;
    });
  }
}
