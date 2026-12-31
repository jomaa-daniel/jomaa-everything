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
  status<T extends string>(choices: readonly T[]) {
    const value = this.string("status");
    return choices.find((choice) => choice === value) ?? this.fail();
  }
  check<T extends string>(choices: readonly T[]) {
    this.exact("feature", "status", "message", "evidence");
    const result = { feature: this.text("feature"), message: this.text("message"), status: this.status(choices) };
    const raw = this.value("evidence");
    if (result.status !== ImageStatus.Passed) {
      if (raw !== null) this.fail();
      return { ...result, evidence: null };
    }
    const evidence = new Fields(raw, "installed startup").exact("bootId");
    const bootId = evidence.string("bootId");
    if (!bootId || !bootIdFormat.test(bootId)) this.fail();
    return { ...result, evidence: { bootId } };
  }
  summary() {
    const seen = new Set<string>();
    for (const feature of this.list("features")) {
      if (typeof feature !== "string" || !feature || seen.has(feature)) this.fail();
      seen.add(feature);
    }
    if (!seen.size) this.fail();
    return {
      id: this.text("id"),
      createdAt: this.int("createdAt") ?? this.fail(),
      status: this.status(runStatuses),
      features: [...seen],
    };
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
  const type = data.string("type");
  if (type === Output.Check) {
    const raw = data.exact("type", "check").value("check");
    const check = new EventData(raw, "check event").check(reportedStatuses);
    return { type, ...check } as const;
  }
  if (type === Output.Result) {
    data.exact("type", "status", "message");
    return { type, status: data.status(resultStatuses), message: data.text("message") } as const;
  }
  if (type !== Output.Stage) return data.fail();
  data.exact("type", "stage", "message", "runtimeTargetId");
  return {
    type,
    stage: data.text("stage"),
    message: data.text("message"),
    runtimeTargetId: data.runtimeTargetId(),
  } as const;
}

export function imageSummary(value: unknown) {
  return new EventData(value, "imaging summary").summary();
}

export function verifyStartup(checks: ImageCheck[], status: ImageRun["status"]) {
  let startup: string | undefined;
  for (const { status: result, evidence } of checks) {
    if (status === ImageStatus.Queued && result !== ImageStatus.Pending) throw new Error("Invalid queued check");
    if (terminal(status) && !terminal(result)) throw new Error("Unfinished check in completed image");
    if (status === ImageStatus.Passed && result !== ImageStatus.Passed)
      throw new Error("Selected functions did not pass verification");
    if (evidence) {
      startup ??= evidence.bootId;
      if (startup !== evidence.bootId) throw new Error("Inconsistent boot IDs from installed startup");
    }
  }
}

export function imageRun(value: unknown): ImageRun {
  const data = new EventData(value, "imaging run");
  const summary = data.summary();
  data.exact(
    ...Object.keys(summary),
    "targetId",
    "runtimeTargetId",
    "checks",
    "wifiTransport",
    "message",
    "stage",
    "updatedAt",
  );
  const wifiTransport = data.string("wifiTransport");
  if (wifiTransport !== null && !isWifiTransport(wifiTransport)) return data.fail();
  const raw = data.list("checks");
  if (raw.length !== summary.features.length) data.fail();
  const checks = raw.map((row, index) => {
    const check = new EventData(row, "image check").check(checkStatuses);
    if (check.feature !== summary.features[index]) data.fail();
    return check;
  });
  verifyStartup(checks, summary.status);
  return {
    ...summary,
    targetId: data.text("targetId"),
    checks,
    wifiTransport,
    runtimeTargetId: data.runtimeTargetId(),
    message: data.text("message"),
    stage: data.text("stage"),
    updatedAt: data.int("updatedAt") ?? data.fail(),
  };
}
