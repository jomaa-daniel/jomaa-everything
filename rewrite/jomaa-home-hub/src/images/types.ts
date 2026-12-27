import type { PicoWiring } from "../pico-wiring.js";
import type { WifiTransport } from "../pico-pins.js";
export const bootIdFormat = /^[a-f0-9]{32}$/;
export const terminal = (status: string) => status === "passed" || status === "failed";

export const runStatuses = ["queued", "running", "passed", "failed"] as const;
export const checkStatuses = ["pending", "running", "passed", "failed"] as const;
export const reportedStatuses = ["running", "passed", "failed"] as const;
export const resultStatuses = ["passed", "failed"] as const;
export const oneOf = <T extends string>(values: readonly T[], value: string | null): value is T =>
  values.some((x) => x === value);
export const ssidMaxBytes = 32;
export const passwordMaxBytes = 64;

export interface Feature {
  id: string;
  label: string;
  description: string;
  requires: string[];
  requiresAny?: string[];
  default: boolean;
}
export interface PicoTarget {
  id: string;
  name: string;
  mode: "runtime" | "bootsel";
  uniqueId: string | null;
  description: string;
  available: boolean;
  unavailableReason: string | null;
}

export interface WifiSettings {
  ssid: string;
  password: string | null;
  transport: WifiTransport;
}
export interface PicoState {
  wiring?: PicoWiring;
  features: string[];
  wifi: Omit<WifiSettings, "password"> | null;
}
export interface FlashRequest {
  wiring?: PicoWiring;
  features: string[];
  wifi: WifiSettings | null;
}
export interface ImageCheck {
  feature: string;
  status: (typeof checkStatuses)[number];
  message: string;
  evidence: Record<string, unknown> | null;
}
export type ImageEvent =
  | { type: "stage"; stage: string; message: string; runtimeTargetId: string | null }
  | {
      type: "check";
      feature: string;
      status: (typeof reportedStatuses)[number];
      message: string;
      evidence: unknown;
    }
  | { type: "result"; status: (typeof resultStatuses)[number]; message: string };
export interface ImageRun {
  id: string;
  targetId: string;
  runtimeTargetId: string | null;
  features: string[];
  status: (typeof runStatuses)[number];
  wifiTransport: WifiTransport | null;
  stage: string;
  message: string;
  createdAt: number;
  updatedAt: number;
  checks: ImageCheck[];
}
type PicoHistoryEntry = Pick<ImageRun, "id" | "features" | "status" | "createdAt">;
export type PicoInventoryTarget = PicoTarget & { history: PicoHistoryEntry[] };
export interface PicoImager {
  discover(): Promise<PicoTarget[]>;
  catalog(): Promise<{ features: Feature[]; defaultWifiTransport: WifiTransport }>;
  state(targetId: string): Promise<PicoState>;
  configure?(targetId: string, wiring: PicoWiring): Promise<PicoState>;
  /** Flashes the target, passing each structured event it reports, unvalidated, to emit. */
  flash(targetId: string, request: FlashRequest, emit: (event: unknown) => void): Promise<void>;
}
export interface ImageSettings {
  command: string[];
  runStateFile: string;
  pollMilliseconds: number;
  historyLimit: number;
  commandTimeoutSeconds: number;
  inspectionTimeoutSeconds: number;
  flashTimeoutSeconds: number;
  maxOutputBytes: number;
  maxRequestBytes: number;
}

export class PicoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
