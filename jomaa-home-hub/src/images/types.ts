import { Rejection } from "../rejection.js";
import type { PicoWiring } from "../pico-wiring.js";
import type { WifiTransport } from "../pico-pins.js";
export const bootIdFormat = /^[a-f0-9]{32}$/;
export enum ImageStatus {
  Pending = "pending",
  Queued = "queued",
  Running = "running",
  Passed = "passed",
  Failed = "failed",
}
export const resultStatuses = [ImageStatus.Passed, ImageStatus.Failed] as const;
export const reportedStatuses = [ImageStatus.Running, ...resultStatuses] as const;
export const runStatuses = [ImageStatus.Queued, ...reportedStatuses] as const;
export const checkStatuses = [ImageStatus.Pending, ...reportedStatuses] as const;
export const terminal = (status: ImageStatus) => resultStatuses.some((choice) => choice === status);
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
export interface FlashRequest extends PicoState {
  wifi: WifiSettings | null;
}
export interface ImageCheck {
  feature: string;
  status: (typeof checkStatuses)[number];
  message: string;
  evidence: { bootId: string } | null;
}
export type ImageEvent = ReturnType<typeof import("./events.js").imageEvent>;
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
export type ImageSettings = ReturnType<typeof import("./options.js").imageSettings>;

export class PicoError extends Rejection {}
