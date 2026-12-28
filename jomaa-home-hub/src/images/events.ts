import { Fields, isObject } from "../json.js";
import { isWifiTransport } from "../pico-pins.js";
import {
  oneOf,
  runStatuses,
  checkStatuses,
  reportedStatuses,
  resultStatuses,
  type ImageEvent,
  type ImageCheck,
  type ImageRun,
} from "./types.js";
/** Validates one structured event reported by an imager. */
export function imageEvent(value: unknown): ImageEvent {
  const f = new Fields(value, "imaging event");
  const type = f.string("type");
  if (type === "stage") {
    f.only("type", "stage", "message", "runtimeTargetId").required("type", "stage", "message", "runtimeTargetId");
    const stage = f.string("stage");
    const message = f.string("message");
    const runtimeTargetId = f.string("runtimeTargetId");
    if (
      stage === null ||
      message === null ||
      (runtimeTargetId !== null && !/^runtime-[a-f0-9]+$/.test(runtimeTargetId))
    )
      throw new Error("Invalid stage event");
    return { type, stage, message, runtimeTargetId };
  }
  if (type === "check") {
    f.only("type", "check").required("type", "check");
    const check = new Fields(f.value("check"), "image check")
      .only("feature", "status", "message", "evidence")
      .required("feature", "status", "message", "evidence");
    const feature = check.string("feature");
    const status = check.string("status");
    const message = check.string("message");
    if (feature === null || message === null || !oneOf(reportedStatuses, status))
      throw new Error("Invalid check event");
    return { type, feature, status, message, evidence: check.value("evidence") };
  }
  if (type === "result") {
    f.only("type", "status", "message").required("type", "status", "message");
    const status = f.string("status");
    const message = f.string("message");
    if (message === null || !oneOf(resultStatuses, status)) throw new Error("Invalid result event");
    return { type, status, message };
  }
  throw new Error("Invalid imaging event");
}

/** Reads one stored run from the private run file. */
export function storedRun(value: unknown): ImageRun {
  const f = new Fields(value, "stored imaging run");
  const string = (key: string) => {
    const result = f.string(key);
    if (result === null) throw new Error("Invalid stored imaging run");
    return result;
  };
  const time = (key: string) => {
    const result = f.int(key);
    if (result === null) throw new Error("Invalid stored imaging run");
    return result;
  };
  const status = f.string("status");
  const wifiTransport = f.string("wifiTransport");
  const features = f.list("features").filter((x): x is string => typeof x === "string");
  if (
    !oneOf(runStatuses, status) ||
    (wifiTransport !== null && !isWifiTransport(wifiTransport)) ||
    features.length !== f.list("features").length
  )
    throw new Error("Invalid stored imaging run");
  const checks = f.list("checks").map((item): ImageCheck => {
    const check = new Fields(item, "stored image check");
    const feature = check.string("feature");
    const checkStatus = check.string("status");
    const message = check.string("message");
    const evidence = check.value("evidence");
    if (
      feature === null ||
      message === null ||
      !oneOf(checkStatuses, checkStatus) ||
      !(evidence === null || isObject(evidence))
    )
      throw new Error("Invalid stored image check");
    return { feature, status: checkStatus, message, evidence };
  });
  return {
    id: string("id"),
    targetId: string("targetId"),
    runtimeTargetId: f.string("runtimeTargetId"),
    features,
    status,
    wifiTransport,
    stage: string("stage"),
    message: string("message"),
    createdAt: time("createdAt"),
    updatedAt: time("updatedAt"),
    checks,
  };
}
