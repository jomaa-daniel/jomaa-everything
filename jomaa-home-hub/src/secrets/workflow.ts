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

function progress(status: unknown, result: unknown): Progress {
  const state = Object.values(RunState).find((choice) => choice === status);
  if (state === RunState.Completed) {
    const conclusion = Object.values(Conclusion).find((choice) => choice === result);
    if (conclusion) return { status: state, conclusion };
  } else if (state && result === null) return { status: state, conclusion: null };
  throw new JsonShapeError("inconsistent workflow status and conclusion");
}
export function workflowRun(value: unknown): WorkflowRun {
  const input = new Fields(value, "workflow run");
  const id = input.int("id"),
    attempt = input.int("attempt");
  if (!id || !attempt || id < 1 || attempt < 1)
    throw new JsonShapeError("workflow run must have a positive id and attempt");
  const url = input.string("url");
  if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:")
    throw new JsonShapeError("invalid workflow URL");
  return { id, attempt, url, ...progress(input.string("status"), input.string("conclusion")) };
}

export function outcome(expected: WorkflowRun, actual: WorkflowRun) {
  if (actual.id !== expected.id || actual.attempt > expected.attempt)
    throw new Error("The deployment attempt changed. Check its status on GitHub.");
  const waiting = actual.attempt < expected.attempt;
  const finished = !waiting && actual.status === RunState.Completed;
  return { waiting, finished, succeeded: finished && actual.conclusion === Conclusion.Success };
}
