import { Fields } from "../json.js";
import { isWifiTransport } from "../pico-pins.js";
import {
  ImageStatus,
  bootIdFormat,
  terminal,
  runStatuses,
  checkStatuses,
  reportedStatuses,
  resultStatuses,
  type ImageCheck,
  type ImageRun,
} from "./types.js";

class EventData extends Fields {
  constructor(
    value: unknown,
    private readonly label: string,
  ) {
    super(value, label);
  }
  fail(): never {
    throw new Error("Invalid " + this.label);
  }
  text(key: string) {
    return this.string(key) ?? this.fail();
  }
  timestamp(key: string) {
    return this.int(key) ?? this.fail();
  }
  status<T extends string>(choices: readonly T[]) {
    const value = this.string("status");
    return choices.find((choice) => choice === value) ?? this.fail();
  }
  check<T extends string>(choices: readonly T[]) {
    const feature = this.text("feature"),
      message = this.text("message");
    const status = this.status(choices);
    const raw = this.value("evidence");
    if (status !== ImageStatus.Passed) {
      if (raw !== null) this.fail();
      return { feature, status, message, evidence: null };
    }
    const bootId = new Fields(raw, "installed startup").exact("bootId").string("bootId");
    if (!bootId || !bootIdFormat.test(bootId)) this.fail();
    return { feature, status, message, evidence: { bootId } };
  }
  runtimeTargetId() {
    const id = this.string("runtimeTargetId");
    if (id !== null && !/^runtime-[a-f0-9]+$/.test(id)) this.fail();
    return id;
  }
}

export enum Output {
  Stage = "stage",
  Check = "check",
  Result = "result",
}
export function imageEvent(value: unknown) {
  const data = new EventData(value, "imaging event");
  switch (data.string("type")) {
    case Output.Check: {
      data.exact("type", "check");
      const item = new EventData(data.value("check"), "check event").exact("feature", "status", "message", "evidence");
      return { type: Output.Check, ...item.check(reportedStatuses) } as const;
    }
    case Output.Stage: {
      data.exact("type", "stage", "message", "runtimeTargetId");
      const runtimeTargetId = data.runtimeTargetId();
      return { type: Output.Stage, runtimeTargetId, stage: data.text("stage"), message: data.text("message") } as const;
    }
    case Output.Result:
      data.exact("type", "status", "message");
      return { type: Output.Result, status: data.status(resultStatuses), message: data.text("message") } as const;
    default:
      return data.fail();
  }
}

export function imageSummary(value: unknown) {
  const data = new EventData(value, "imaging summary");
  const features = data.list("features").map((id) => (typeof id === "string" && id ? id : data.fail()));
  if (!features.length || new Set(features).size !== features.length) data.fail();
  return { id: data.text("id"), createdAt: data.timestamp("createdAt"), status: data.status(runStatuses), features };
}

export function verifyStartup(checks: ImageCheck[], status: ImageRun["status"]) {
  const boots = new Set<string>();
  for (const check of checks) {
    if (status === ImageStatus.Queued && check.status !== ImageStatus.Pending) throw new Error("Invalid queued check");
    if (terminal(status) && !terminal(check.status)) throw new Error("Unfinished check in completed image");
    if (status === ImageStatus.Passed && check.status !== ImageStatus.Passed)
      throw new Error("Selected functions did not pass verification");
    if (check.evidence) boots.add(check.evidence.bootId);
  }
  if (boots.size > 1) throw new Error("Inconsistent boot IDs from installed startup");
}

export function imageRun(value: unknown): ImageRun {
  const data = new EventData(value, "imaging run").exact(
    "id",
    "targetId",
    "runtimeTargetId",
    "features",
    "checks",
    "wifiTransport",
    "status",
    "message",
    "stage",
    "createdAt",
    "updatedAt",
  );
  const summary = imageSummary(value);
  const wifiTransport = data.string("wifiTransport");
  if (wifiTransport !== null && !isWifiTransport(wifiTransport)) return data.fail();
  const checks = data
    .list("checks")
    .map((item) =>
      new EventData(item, "image check").exact("feature", "status", "message", "evidence").check(checkStatuses),
    );
  if (checks.length !== summary.features.length) data.fail();
  for (const [index, check] of checks.entries()) {
    if (check.feature !== summary.features[index]) data.fail();
  }
  verifyStartup(checks, summary.status);
  return {
    ...summary,
    targetId: data.text("targetId"),
    checks,
    wifiTransport,
    runtimeTargetId: data.runtimeTargetId(),
    message: data.text("message"),
    stage: data.text("stage"),
    updatedAt: data.timestamp("updatedAt"),
  };
}
