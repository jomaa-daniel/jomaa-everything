import type { GoveeLight } from "../govee.js";
import type { Hub, DeviceTarget } from "../hub.js";
import { settings } from "../settings.js";

export enum CloudConnection {
  Online = "online",
  Offline = "offline",
  Unknown = "unknown",
}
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
    const signal = AbortSignal.timeout(settings.health.goveeStatusTimeoutSeconds * 1000);
    const bindings = this.hub.cloudLights();
    const work = bindings.entries();
    const results: Array<DeviceTarget & ConnectionStatus> = [];
    const consume = async () => {
      for (const [index, { device, target }] of work) {
        results[index] = { ...target, ...(await this.check(device, signal)) };
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(bindings.length, settings.health.goveeStatusConcurrency) }, consume),
    );
    return results;
  }

  private check(device: GoveeLight, signal: AbortSignal) {
    const previous = this.#cache.get(device);
    if (previous && this.now() < previous.expiresAt) return previous.result;
    const result = this.read(device, signal);
    this.#cache.set(device, { result, expiresAt: Infinity });
    void result.then(({ checkedAt }) => {
      this.#cache.set(device, { result, expiresAt: checkedAt + 1000 * settings.health.goveeStatusCacheSeconds });
    });
    return result;
  }
  private async read(device: GoveeLight, signal: AbortSignal): Promise<ConnectionStatus> {
    const observed = (status: ConnectionStatus["status"], reason: string | null): ConnectionStatus => ({
      status,
      reason,
      checkedAt: this.now(),
      statusSource: "Govee cloud",
    });
    try {
      const state = await device.connection(signal);
      if (state === null) return observed(CloudConnection.Unknown, "Govee did not return connection status.");
      return observed(state ? CloudConnection.Online : CloudConnection.Offline, null);
    } catch {
      return observed(CloudConnection.Unknown, "The Govee status check failed.");
    }
  }
}
