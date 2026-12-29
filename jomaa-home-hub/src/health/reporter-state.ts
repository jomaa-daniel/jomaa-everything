export enum ReporterState {
  Pending = "pending",
  Online = "online",
  Degraded = "degraded",
  Offline = "offline",
  Revoked = "revoked",
}

export function reporterState(value: unknown) {
  const state = Object.values(ReporterState).find((item) => item === value);
  if (!state) throw new Error("Invalid reporter status");
  return state;
}

type Reporter = { status: `${ReporterState}` };
export function online(device: Reporter) {
  const state = reporterState(device.status);
  return state === ReporterState.Online || state === ReporterState.Degraded;
}
export function revoked(device: Reporter) {
  return reporterState(device.status) === ReporterState.Revoked;
}

export enum CloudConnection {
  Online = "online",
  Offline = "offline",
  Unknown = "unknown",
}

export function cloudConnection(value: unknown) {
  const state = Object.values(CloudConnection).find((item) => item === value);
  if (!state) throw new Error("Invalid cloud connection");
  return state;
}
