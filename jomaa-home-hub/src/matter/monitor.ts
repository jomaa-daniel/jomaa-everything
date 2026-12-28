import { vendorAttribute } from "./descriptors.js";
import type { Log } from "../log.js";
import type { MatterInventory } from "./inventory.js";
import { domain } from "../domain-settings.js";
export const uptimeAttribute = "0/51/2";

/** Converts the device's diagnostic value to a safe JSON number. */
export function uptimeSeconds(value: unknown): number | null {
  const seconds = typeof value === "bigint" ? Number(value) : value;
  if (typeof seconds !== "number" || seconds < 0 || !Number.isSafeInteger(seconds)) return null;
  return seconds;
}

export interface ObservationReader {
  nodes(): Array<{ nodeId: number; available: boolean; supportsUptime: boolean }>;
  hasNode(nodeId: number): boolean;
  read(nodeId: number, paths: string[]): Promise<Readonly<Record<string, unknown>>>;
}

type ObservationTarget = ReturnType<ObservationReader["nodes"]>[number];

/** Poll one snapshot per cycle. Retire pending reads when a capability refresh invalidates them. */
export class MatterMonitor {
  readonly #pending = new Map<number, Promise<void>>();
  readonly #missing = new Set<number>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(
    private readonly reader: ObservationReader,
    private readonly inventory: MatterInventory,
    private readonly log: Log,
  ) {}
  start() {
    if (!this.#timer) this.#cycle();
  }
  #cycle() {
    if (this.#stopped) return;
    for (const candidate of this.reader.nodes()) void this.#schedule(candidate);
    this.#timer = setTimeout(() => {
      this.#cycle();
    }, domain.matter.probeMs).unref();
  }
  probe(nodeId: number) {
    if (this.#stopped || this.#pending.has(nodeId)) return;
    const target = this.reader.nodes().find((item) => item.nodeId === nodeId);
    return target ? this.#schedule(target) : undefined;
  }
  #schedule({ nodeId, available, supportsUptime }: ObservationTarget) {
    if (!available || this.#pending.has(nodeId) || this.#stopped) return;
    const current = (): boolean => this.#pending.get(nodeId) === task;
    const withUptime = supportsUptime || !this.#missing.has(nodeId);
    const task: Promise<void> = Promise.resolve()
      .then(async () => {
        if (!current() || !this.reader.hasNode(nodeId)) return;
        const paths = withUptime ? [vendorAttribute, uptimeAttribute] : [vendorAttribute];
        const result = await this.reader.read(nodeId, paths);
        if (!current() || !this.reader.hasNode(nodeId)) return;
        if (withUptime && !(uptimeAttribute in result)) this.#missing.add(nodeId);
        this.inventory.seen(nodeId, uptimeSeconds(result[uptimeAttribute]));
      })
      .catch((err: unknown) => {
        if (current()) this.log.warn("matter diagnostic read failed", { nodeId, err });
      })
      .finally(() => {
        if (current()) this.#pending.delete(nodeId);
      });
    this.#pending.set(nodeId, task);
    return task;
  }
  forget(nodeId: number) {
    this.#pending.delete(nodeId);
    this.#missing.delete(nodeId);
  }
  refreshCapabilities(nodeId: number) {
    this.forget(nodeId);
    void this.probe(nodeId);
  }
  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#pending.clear();
  }
}
