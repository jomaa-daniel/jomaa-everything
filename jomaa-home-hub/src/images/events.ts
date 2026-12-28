import { Fields, isObject } from "../json.js";
import { isWifiTransport } from "../pico-pins.js";
import {
  oneOf,
  runStatuses,
  checkStatuses,
  reportedStatuses,
  resultStatuses,
  type ImageEvent,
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
    return oneOf(choices, value) ? value : this.fail();
  }
  check<T extends string>(choices: readonly T[]) {
    const feature = this.text("feature"),
      message = this.text("message");
    return { feature, status: this.status(choices), message, evidence: this.value("evidence") };
  }
  storedCheck() {
    const check = this.check(checkStatuses);
    const { evidence } = check;
    if (evidence !== null && !isObject(evidence)) this.fail();
    return { ...check, evidence };
  }
}

enum Output {
  Stage = "stage",
  Check = "check",
  Result = "result",
}
export function imageEvent(value: unknown): ImageEvent {
  const data = new EventData(value, "imaging event");
  switch (data.string("type")) {
    case Output.Check: {
      data.exact("type", "check");
      const item = new EventData(data.value("check"), "check event").exact("feature", "status", "message", "evidence");
      return { type: Output.Check, ...item.check(reportedStatuses) };
    }
    case Output.Stage: {
      data.exact("type", "stage", "message", "runtimeTargetId");
      const runtimeTargetId = data.string("runtimeTargetId");
      if (runtimeTargetId !== null && !/^runtime-[a-f0-9]+$/.test(runtimeTargetId))
        throw new Error("Invalid stage event");
      return { type: Output.Stage, runtimeTargetId, stage: data.text("stage"), message: data.text("message") };
    }
    case Output.Result:
      data.exact("type", "status", "message");
      return { type: Output.Result, status: data.status(resultStatuses), message: data.text("message") };
    default:
      return data.fail();
  }
}

export function storedRun(value: unknown): ImageRun {
  const data = new EventData(value, "stored imaging run");
  const wifiTransport = data.string("wifiTransport");
  if (wifiTransport !== null && !isWifiTransport(wifiTransport)) return data.fail();
  const features = data.list("features").map((id) => (typeof id === "string" ? id : data.fail()));
  const checks = data.list("checks").map((item) => new EventData(item, "stored image check").storedCheck());
  return {
    id: data.text("id"),
    targetId: data.text("targetId"),
    features,
    checks,
    wifiTransport,
    runtimeTargetId: data.string("runtimeTargetId"),
    status: data.status(runStatuses),
    message: data.text("message"),
    stage: data.text("stage"),
    createdAt: data.timestamp("createdAt"),
    updatedAt: data.timestamp("updatedAt"),
  };
}
