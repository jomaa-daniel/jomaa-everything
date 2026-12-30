import type { GoveeLight } from "../govee.js";
import type { Hub, DeviceTarget } from "../hub.js";
import { settings } from "../settings.js";

import { CloudConnection } from "./reporter-state.js";
export interface ConnectionStatus {
  status: CloudConnection;
  checkedAt: number;
  statusSource: "Govee cloud";
  reason: string | null;
}

/** Shares read-only cloud checks across inventory refreshes. */
export class Connectivity {
  readonly #cache = new WeakMap<GoveeLight, { expiresAt: number; result: Promise<ConnectionStatus> }>();
  constructor(
    private readonly hub: Hub,
    private readonly now: () => number = Date.now,
  ) {}

  async govee(): Promise<Array<DeviceTarget & ConnectionStatus>> {
    const { goveeStatusConcurrency, goveeStatusTimeoutSeconds } = settings.health;
    const signal = AbortSignal.timeout(goveeStatusTimeoutSeconds * 1000);
    const lights = this.hub.cloudLights();
    const queue = lights.entries();
    const results: Array<DeviceTarget & ConnectionStatus> = [];
    const workers = Math.min(goveeStatusConcurrency, lights.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (const [index, binding] of queue) {
          const status = await this.check(binding.device, signal);
          results[index] = { ...binding.target, ...status };
        }
      }),
    );
    return results;
  }

  private check(device: GoveeLight, signal: AbortSignal) {
    const previous = this.#cache.get(device);
    if (previous && this.now() < previous.expiresAt) return previous.result;
    const entry = { expiresAt: Infinity, result: this.read(device, signal) };
    this.#cache.set(device, entry);
    void entry.result.then(({ checkedAt }) => {
      entry.expiresAt = checkedAt + settings.health.goveeStatusCacheSeconds * 1000;
    });
    return entry.result;
  }
  private async read(device: GoveeLight, signal: AbortSignal): Promise<ConnectionStatus> {
    let status = CloudConnection.Unknown;
    let reason: string | null = null;
    try {
      const online = await device.connection(signal);
      if (online === null) reason = "Govee did not return connection status.";
      else status = online ? CloudConnection.Online : CloudConnection.Offline;
    } catch {
      reason = "The Govee status check failed.";
    }
    return { status, reason, checkedAt: this.now(), statusSource: "Govee cloud" };
  }
}
