import { terminal } from "../../../dist/images/types.js";
import { FeaturePlan } from "../../../dist/images/feature-plan.js";
import { Panel } from "./selection.js";

export const active = (run) => !!run && !terminal(run.status);
const matches = (target, run) => target.id === run.targetId || target.id === run.runtimeTargetId;

function record(target, run) {
  if (!matches(target, run)) return target;
  const { id, features, status, createdAt } = run;
  const summary = { id, features, status, createdAt };
  const index = target.history.findIndex((item) => item.id === id);
  const history = index < 0 ? [summary, ...target.history] : target.history.with(index, summary);
  return { ...target, history };
}

// The open panel can outlive its USB identity when a BOOTSEL board reboots.
function inventory({ panel }, boards, run) {
  const targets = run ? boards.map((board) => record(board, run)) : boards;
  if (!panel) return { targets };
  const current = targets.find((board) => board.id === panel.target.id);
  const target = current ?? (run ? record(panel.target, run) : panel.target);
  return { targets, panel: { ...panel, target } };
}

export function updateInventory(state, snapshot, observed) {
  const advertised = snapshot.activeRunId === observed?.id ? null : snapshot.activeRunId;
  return {
    ...inventory(state, snapshot.targets, observed),
    activeRunId: state.activeRunId ?? advertised,
    pollMilliseconds: snapshot.pollMilliseconds,
    loading: false,
  };
}

export function reportRun(state, run) {
  const change = inventory(state, state.targets, run);
  change.activeRunId = active(run) ? run.id : null;
  const panel = change.panel;
  if (panel && matches(panel.target, run)) {
    panel.run = run;
    panel.pollError = null;
    if (active(run) && panel.phase === Panel.ready) {
      panel.selected = FeaturePlan.restore(panel.features, run.features);
      panel.transport = run.wifiTransport ?? panel.transport;
    }
  }
  return change;
}
