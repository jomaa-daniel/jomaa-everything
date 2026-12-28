import { execFile } from "node:child_process";
import { promisify } from "node:util";
/** The GitHub CLI's token, or why there is none. Reasons never contain the token. */
export type CliToken = { token: string } | { unavailable: string };

const execFileAsync = promisify(execFile);

/** The arguments that make the GitHub CLI print its login's token. */
const tokenArgs = ["auth", "token"];

/** Reads the token of the GitHub CLI login by running `<command> auth token`, without a shell. */
export class GitHubCli {
  constructor(
    private readonly command: string,
    private readonly timeoutMs: number,
  ) {}

  async token(): Promise<CliToken> {
    const invocation = [this.command, ...tokenArgs].join(" ");
    try {
      const result = await execFileAsync(this.command, tokenArgs, { timeout: this.timeoutMs, encoding: "utf8" });
      const token = result.stdout.trim();
      return token ? { token } : { unavailable: invocation + " printed no token" };
    } catch (cause) {
      return { unavailable: this.#reason(invocation, cause) };
    }
  }
  #reason(invocation: string, cause: unknown) {
    const failure = cause instanceof Error ? cause : null;
    const status = failure && "code" in failure ? failure.code : undefined;
    if (status === "ENOENT") return "the GitHub CLI is not installed at " + this.command;
    if (failure && "killed" in failure && failure.killed === true)
      return `${invocation} did not finish within ${this.timeoutMs / 1000} seconds`;
    if (typeof status === "number") return `${invocation} failed with exit code ${status}`;
    const detail = typeof status === "string" ? " (" + status + ")" : "";
    return invocation + " could not run" + detail;
  }
}
