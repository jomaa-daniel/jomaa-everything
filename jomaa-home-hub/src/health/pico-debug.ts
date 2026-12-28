import { randomUUID } from "node:crypto";
import { Fields } from "../json.js";
import { HealthError, online } from "./reporter.js";
import type { HealthStore } from "./store.js";
import { capture, SampleWindow } from "../images/samples.js";

class CaptureLease {
  readonly token = randomUUID();
  readonly #window = new SampleWindow();
  readonly #expiry: NodeJS.Timeout;
  constructor(
    private readonly boot: string,
    private readonly installation: string,
    private readonly revision: number,
    expire: () => void,
  ) {
    this.#expiry = setTimeout(expire, capture.leaseMilliseconds).unref();
  }
  matches(boot: string | undefined, installId: string, revision: number) {
    return this.boot === boot && this.installation === installId && this.revision === revision;
  }
  close() {
    clearTimeout(this.#expiry);
  }
  view() {
    this.#expiry.refresh();
    const { sampleMilliseconds, reportMilliseconds, leaseMilliseconds } = capture;
    return { bootId: this.boot, ...this.#window.snapshot(), sampleMilliseconds, reportMilliseconds, leaseMilliseconds };
  }
  receive(value: unknown, inverted: () => boolean | null) {
    if (value !== undefined) {
      const keys = ["session", "bootId", "samples"];
      const fields = new Fields(value, "debug").only(...keys).required(...keys);
      if (fields.string("session") === this.token && fields.string("bootId") === this.boot)
        this.#window.append(fields.list("samples"), inverted());
    }
    return this.token;
  }
}

/** Only a viewer may renew the lease. Reports cannot revive an expired capture. */
export class PicoDebug {
  readonly #active = new Map<string, CaptureLease>();
  constructor(private readonly store: HealthStore) {}
  view(id: string) {
    const device = this.store.get(id);
    const config = this.store.configurations.get(id);
    if (!config || !online(device) || !device.latest) throw new HealthError(409, "Waiting for a connected Pico");
    const { revision, installId, appliedRevision } = config;
    if (appliedRevision !== revision) throw new HealthError(409, "Waiting for saved connections to apply");
    const previous = this.#active.get(id);
    const boot = device.latest.bootId;
    if (previous?.matches(boot, installId, revision)) return previous.view();
    previous?.close();
    const lease = new CaptureLease(boot, installId, revision, () => {
      if (this.#active.get(id) === lease) this.#active.delete(id);
    });
    this.#active.set(id, lease);
    return lease.view();
  }
  report(id: string, value: unknown, installId: string, revision: number) {
    const lease = this.#active.get(id);
    if (!lease) return null;
    const reporter = this.store.get(id);
    if (!lease.matches(reporter.latest?.bootId, installId, revision)) return null;
    return lease.receive(value, () => this.store.fan.forDevice(reporter)?.report.inverted ?? capture.inverted);
  }
}
