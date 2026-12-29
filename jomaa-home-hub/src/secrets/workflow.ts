import { Fields, JsonShapeError } from "../json.js";

export enum RunState {
  Queued = "queued",
  Requested = "requested",
  Waiting = "waiting",
  Pending = "pending",
  InProgress = "in_progress",
  Completed = "completed",
}
enum Conclusion {
  Success = "success",
  Failure = "failure",
  Cancelled = "cancelled",
  TimedOut = "timed_out",
  Skipped = "skipped",
  ActionRequired = "action_required",
  Neutral = "neutral",
  Stale = "stale",
  StartupFailure = "startup_failure",
}

type Progress =
  | { status: Exclude<RunState, RunState.Completed>; conclusion: null }
  | { status: RunState.Completed; conclusion: Conclusion };

export type WorkflowRun = { id: number; attempt: number; url: string } & Progress;

export function workflowRun(value: unknown): WorkflowRun {
  const fields = new Fields(value, "workflow run");
  const id = fields.int("id"),
    attempt = fields.int("attempt"),
    url = fields.string("url");
  if (id === null || id < 1 || attempt === null || attempt < 1)
    throw new JsonShapeError("workflow run must have a positive id and attempt");
  if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:")
    throw new JsonShapeError("invalid workflow URL");
  const state = fields.string("status"),
    result = fields.string("conclusion");
  const status = Object.values(RunState).find((s) => s === state);
  if (status === RunState.Completed) {
    const conclusion = Object.values(Conclusion).find((c) => c === result);
    if (conclusion) return { id, url, attempt, status, conclusion };
  } else if (status && result === null) return { id, url, attempt, status, conclusion: null };
  throw new JsonShapeError("inconsistent workflow status and conclusion");
}

export function outcome(expected: WorkflowRun, actual: WorkflowRun) {
  if (actual.id !== expected.id || actual.attempt > expected.attempt)
    throw new Error("The deployment attempt changed. Check its status on GitHub.");
  const waiting = actual.attempt < expected.attempt;
  const finished = !waiting && actual.status === RunState.Completed;
  return { waiting, finished, succeeded: finished && actual.conclusion === Conclusion.Success };
}
