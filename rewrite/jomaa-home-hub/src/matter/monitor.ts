import type { Log } from "../log.js";
import type { MatterInventory } from "./inventory.js";
import { domain } from "../domain-settings.js";
export const uptimeAttribute = "0/51/2";

/** Converts the device's diagnostic value to a safe JSON number. */
export function uptimeSeconds(value: unknown): number | null {
  if (typeof value === "bigint" && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export interface ObservationReader {
  nodes(): Array<{ nodeId: number; available: boolean; supportsUptime: boolean }>;
  hasNode(nodeId: number): boolean;
  read(nodeId: number, paths: string[]): Promise<Readonly<Record<string, unknown>>>;
}

/** Polls available nodes for real contact and optional diagnostic uptime. */
export class MatterMonitor {
  readonly #pending = new Map<number, Promise<void>>();
  readonly #missingUptime = new Set<number>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #stopped = false;

  constructor(
    private readonly reader: ObservationReader,
    private readonly inventory: MatterInventory,
    private readonly log: Log,
  ) {}

  start(): void {
    if (!this.#timer && !this.#stopped) this.#cycle();
  }

  #cycle = (): void => {
    if (this.#stopped) return;
    for (const node of this.reader.nodes()) {
      if (node.available) void this.probe(node.nodeId);
    }
    this.#timer = setTimeout(this.#cycle, domain.matter.probeMs);
    this.#timer.unref();
  };

  probe(nodeId: number): Promise<void> | undefined {
    if (this.#stopped || this.#pending.has(nodeId)) return;
    const node = this.reader.nodes().find((candidate) => candidate.nodeId === nodeId);
    if (!node?.available) return;
    const readUptime = node.supportsUptime || !this.#missingUptime.has(nodeId);
    const paths = ["0/40/1", ...(readUptime ? [uptimeAttribute] : [])];
    const operation = Promise.resolve()
      .then(() => (this.#stopped || !this.reader.hasNode(nodeId) ? undefined : this.reader.read(nodeId, paths)))
      .then((attributes) => {
        if (attributes === undefined || this.#stopped || !this.reader.hasNode(nodeId)) return;
        if (readUptime && !(uptimeAttribute in attributes)) this.#missingUptime.add(nodeId);
        this.inventory.seen(nodeId, uptimeSeconds(attributes[uptimeAttribute]));
      })
      .catch((err: unknown) => {
        if (!this.#stopped) this.log.warn("matter diagnostic read failed", { nodeId, err });
      })
      .finally(() => this.#pending.delete(nodeId));
    this.#pending.set(nodeId, operation);
    return operation;
  }

  refreshCapabilities(nodeId: number): void {
    this.#missingUptime.delete(nodeId);
    void this.probe(nodeId);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
  }
}
