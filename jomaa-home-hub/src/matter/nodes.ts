import type { Invocation } from "./protocol.js";
import type { Observation } from "./inventory.js";
export { summarize } from "./descriptors.js";
/**
 * One commissioned Matter device. Attributes are keyed by
 * "endpoint/cluster/attribute", e.g. "1/6/0" is OnOff on endpoint 1.
 */
export interface MatterNode extends Observation {
  nodeId: number;
  available: boolean;
  isBridge: boolean;
  attributes: Readonly<Record<string, unknown>>;
}

/** The short form of a node, for listing. */
export interface NodeSummary extends Omit<MatterNode, "attributes" | "displayName"> {
  /** Endpoints exposing a boolean OnOff attribute. */
  lightEndpoints: number[];
  vendor: string | null;
  product: string | null;
  label: string | null;
  type: string;
  capabilities: string[];
}

/** What a newly paired node looks like in the commission response. */
export interface CommissionedNode {
  node_id: number;
  available: boolean;
  is_bridge: boolean;
}

/** A device advertising a commissioning window on the local IP network. */
export interface CommissionableDevice {
  instanceName: string;
  deviceName: string;
  vendorId: number;
  productId: number;
  deviceType: number;
  longDiscriminator: number;
  commissioningMode: number;
  addresses: string[];
  port: number;
}

/** Reading nodes and sending them cluster commands, which is all a light needs. */
export interface MatterNodes {
  /** Whether the controller is running and has loaded the commissioned nodes. */
  readonly ready: boolean;
  /** The node, or null if it isn't commissioned (or the controller isn't ready). */
  node(nodeId: number): MatterNode | null;
  invoke(nodeId: number, endpoint: number, ...operation: Invocation): Promise<void>;
}

/** Pairing and fabric management, used by the API. */
export interface MatterAdmin {
  readonly ready: boolean;
  nodes(): NodeSummary[];
  discover(signal: AbortSignal): Promise<CommissionableDevice[]>;
  register(code: string, instanceName: string, signal: AbortSignal): Promise<CommissionedNode>;
  rename(nodeId: number, name: string): Promise<NodeSummary>;
  commission(code: string, networkOnly: boolean, signal: AbortSignal): Promise<CommissionedNode>;
  setWiFiCredentials(ssid: string, password: string): Promise<void>;
  setThreadDataset(dataset: string): Promise<void>;
  removeNode(nodeId: number, signal: AbortSignal): Promise<void>;
}

/** The Matter controller hasn't started (yet), or the hub runs without it. */
export class MatterNotReadyError extends Error {
  constructor() {
    super("Matter controller is not running");
    this.name = "MatterNotReadyError";
  }
}

/** An error the Matter controller returned for a command. */
export class MatterError extends Error {
  constructor(message: string, cause: unknown = null) {
    super(message, { cause });
    this.name = "MatterError";
  }
}

/** Rejects with the signal's reason if it aborts before p settles. */
export async function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel = () => {};
  const promise = new Promise<never>((_, reject) => {
    cancel = () => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : new Error(String(reason)));
    };
  });
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([promise, pending]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export function nodeName(name: string) {
  const label = name.trim();
  if (!label || label.length > 80) throw new RangeError("name must contain 1 to 80 characters");
  return label;
}
