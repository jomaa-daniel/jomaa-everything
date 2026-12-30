export enum ReporterState {
  Pending = "pending",
  Online = "online",
  Degraded = "degraded",
  Offline = "offline",
  Revoked = "revoked",
}

function decode<T extends string>(states: readonly T[], message: string) {
  return (value: unknown) => {
    const known = states.find((state) => state === value);
    if (known === undefined) throw new Error(message);
    return known;
  };
}
export const reporterState = decode(Object.values(ReporterState), "Invalid reporter status");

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

export const cloudConnection = decode(Object.values(CloudConnection), "Invalid cloud connection");
