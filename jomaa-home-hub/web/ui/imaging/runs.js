import { terminal } from "../../../dist/images/types.js";
import { FeaturePlan } from "../../../dist/images/feature-plan.js";
import { Panel } from "./selection.js";
export function active(run) {
  return !!run && !terminal(run.status);
}

export function belongsTo(run, target) {
  return run.targetId === target.id || run.runtimeTargetId === target.id;
}

export function withRun(target, run) {
  if (!belongsTo(run, target)) return target;
  const history = target.history.slice();
  const slot = history.findIndex((entry) => entry.id === run.id);
  const entry = { id: run.id, features: run.features, status: run.status, createdAt: run.createdAt };
  if (slot < 0) history.unshift(entry);
  else history[slot] = entry;
  return { ...target, history };
}

export function updateInventory(state, snapshot, observed) {
  const targets = observed ? snapshot.targets.map((board) => withRun(board, observed)) : snapshot.targets;
  const listed = snapshot.activeRunId === observed?.id ? null : snapshot.activeRunId;
  const activeRunId = state.activeRunId ?? listed;
  const selected = targets.find((board) => board.id === state.panel?.target.id);
  const panel = selected ? { ...state.panel, target: selected } : state.panel;
  return { targets, activeRunId, pollMilliseconds: snapshot.pollMilliseconds, loading: false, panel };
}

export function reportRun(state, run) {
  const targets = state.targets.map((board) => withRun(board, run));
  const activeRunId = active(run) ? run.id : null;
  const panel = state.panel;
  if (!panel || !belongsTo(run, panel.target)) return { targets, activeRunId };
  const target = withRun(panel.target, run);
  const options =
    active(run) && panel.phase === Panel.ready
      ? { selected: FeaturePlan.restore(panel.features, run.features), transport: run.wifiTransport ?? panel.transport }
      : {};
  return { targets, activeRunId, panel: { ...panel, ...options, target, run, pollError: null } };
}

/** One host-wide status read survives changes to the inspected board. */
export function monitorRuns({ schedule, requests, read, delay, receive, fail }) {
  let current = null;
  let cancel;
  const operation = requests.operation();
  function queue(id) {
    cancel = schedule(() => {
      if (id !== current) return;
      cancel = undefined;
      void operation.run(
        (signal) => read(id, signal),
        receive,
        (error) => fail(id, error),
        () => queue(id),
      );
    }, delay());
  }
  return (id) => {
    if (id === current) return;
    current = id;
    cancel?.();
    cancel = undefined;
    operation.cancel();
    if (id !== null) queue(id);
  };
}
