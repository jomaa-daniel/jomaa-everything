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
  readonly #pending = new Map<number, symbol>();
  readonly #missing = new Set<number>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(
    private readonly reader: ObservationReader,
    private readonly inventory: MatterInventory,
    private readonly log: Log,
  ) {}
  start() {
    if (this.#timer || this.#stopped) return;
    const poll = () => {
      if (this.#stopped) return;
      for (const target of this.reader.nodes()) void this.#schedule(target);
      this.#timer = setTimeout(poll, domain.matter.probeMs).unref();
    };
    poll();
  }
  probe(nodeId: number) {
    if (this.#stopped || this.#pending.has(nodeId)) return;
    const target = this.reader.nodes().find((node) => node.nodeId === nodeId);
    if (target) return this.#schedule(target);
    return;
  }
  #schedule({ nodeId, available, supportsUptime }: ObservationTarget) {
    if (this.#stopped || !available || this.#pending.has(nodeId)) return;
    const token = Symbol();
    this.#pending.set(nodeId, token);

    const current = () => this.#pending.get(nodeId) === token;
    const live = () => current() && this.reader.hasNode(nodeId);
    return Promise.resolve().then(async () => {
      try {
        if (!live()) return;
        const uptime = supportsUptime || !this.#missing.has(nodeId);
        const requested = uptime ? [vendorAttribute, uptimeAttribute] : [vendorAttribute];
        const attributes = await this.reader.read(nodeId, requested);
        if (!live()) return;
        if (!(uptimeAttribute in attributes)) this.#missing.add(nodeId);
        this.inventory.seen(nodeId, uptimeSeconds(attributes[uptimeAttribute]));
      } catch (err) {
        if (current()) this.log.warn("matter diagnostic read failed", { nodeId, err });
      } finally {
        if (current()) this.#pending.delete(nodeId);
      }
    });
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
