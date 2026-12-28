import config from "../config.json" with { type: "json" };
import { Status, type Result } from "./report.ts";
import { object } from "./json.ts";

/** Network access used by the checks. */
export interface Probe {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Resolves with the first line the SSH server sends through the tunnel. */
  sshBanner: (url: string, signal: AbortSignal) => Promise<string>;
  password: string;
  now: () => number;
}

const requestTimeoutMs = config.requestTimeoutSeconds * 1000;

export class CheckError extends Error {
  readonly status: Status;

  constructor(message: string, status: Status = Status.Failed) {
    super(message);
    this.status = status;
  }
}

export interface Check {
  group: string;
  name: string;
  url: string;
  run: (signal: AbortSignal) => Promise<string>;
  timeoutMs: number;
}

export function check(
  group: string,
  name: string,
  url: string,
  run: Check["run"],
  timeoutMs = requestTimeoutMs,
): Check {
  return { group, name, url, run, timeoutMs };
}

export interface Reading<T> {
  detail: string;
  value: T;
}

type Outcome<T> = { ok: true; result: Result; value: T } | { ok: false; result: Result };

export async function observe<T>(
  task: Pick<Check, "group" | "name" | "url">,
  now: Probe["now"],
  run: (signal: AbortSignal) => Promise<Reading<T>>,
  timeoutMs = requestTimeoutMs,
): Promise<Outcome<T>> {
  const started = now();
  const result = (status: Status, detail: string): Result => ({
    group: task.group,
    name: task.name,
    url: task.url,
    status,
    detail,
    ms: Math.round(now() - started),
  });
  try {
    const { detail, value } = await run(AbortSignal.timeout(timeoutMs));
    return { ok: true, result: result(Status.Working, detail), value };
  } catch (err) {
    const failure = describeFailure(err, timeoutMs);
    return { ok: false, result: result(failure.status, failure.message) };
  }
}

function describeFailure(err: unknown, timeoutMs: number) {
  if (err instanceof CheckError) return err;
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return new CheckError(`no answer within ${timeoutMs / 1000} s`);
  }
  return new CheckError(err instanceof Error ? err.message : String(err));
}

export async function execute(task: Check, now: Probe["now"]): Promise<Result> {
  const outcome = await observe(
    task,
    now,
    async (signal) => ({
      detail: await task.run(signal),
      value: undefined,
    }),
    task.timeoutMs,
  );
  return outcome.result;
}

export async function readJSON(res: Response, what: string): Promise<Record<string, unknown>> {
  if (!(res.headers.get("content-type") ?? "").startsWith("application/json")) {
    throw new CheckError(
      `${what}: expected JSON, got HTTP ${res.status} ${res.headers.get("content-type") ?? "without a type"}`,
    );
  }
  return object(await res.json(), what);
}

export function expectStatus(res: Response, want: number): void {
  if (res.status !== want) throw new CheckError(`HTTP ${res.status}, expected ${want}`);
}

export function executeAll(plan: Check[], now: Probe["now"]) {
  return Promise.all(plan.map((task) => execute(task, now)));
}
