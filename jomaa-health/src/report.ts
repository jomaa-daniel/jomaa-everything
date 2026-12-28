export const Status = { Working: "ok", Degraded: "warn", Failed: "fail" } as const;
export type Status = (typeof Status)[keyof typeof Status];

export interface Result {
  group: string;
  name: string;
  url: string;
  status: Status;
  detail: string;
  ms: number;
}

export interface Report {
  checkedAt: number;
  status: Status;
  results: Result[];
}

export function worst(results: Result[]): Status {
  if (results.some((r) => r.status === Status.Failed)) return Status.Failed;
  if (results.some((r) => r.status === Status.Degraded)) return Status.Degraded;
  return Status.Working;
}

function isStatus(value: unknown): value is Status {
  return Object.values(Status).some((status) => value === status);
}

function isResult(value: unknown): value is Result {
  return (
    value !== null &&
    typeof value === "object" &&
    "group" in value &&
    typeof value.group === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "url" in value &&
    typeof value.url === "string" &&
    (value.url === "" || value.url.startsWith("https://")) &&
    "detail" in value &&
    typeof value.detail === "string" &&
    "ms" in value &&
    typeof value.ms === "number" &&
    Number.isFinite(value.ms) &&
    "status" in value &&
    isStatus(value.status)
  );
}

export function isReport(value: unknown): value is Report {
  return (
    value !== null &&
    typeof value === "object" &&
    "checkedAt" in value &&
    typeof value.checkedAt === "number" &&
    Number.isSafeInteger(value.checkedAt) &&
    "results" in value &&
    Array.isArray(value.results) &&
    value.results.every(isResult) &&
    "status" in value &&
    value.status === worst(value.results)
  );
}
