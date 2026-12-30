import { randomUUID } from "node:crypto";
import { Fields } from "../json.js";
import { HealthError, online, requireReporter } from "./reporter.js";
import type { HealthStore } from "./store.js";
import { capture, SampleWindow } from "../images/samples.js";

function lease(bootId: string, installId: string, revision: number, expire: () => void) {
  const session = randomUUID();
  const window = new SampleWindow();
  const { sampleMilliseconds, reportMilliseconds, leaseMilliseconds } = capture;
  const timer = setTimeout(expire, leaseMilliseconds).unref();
  return {
    matches: (boot: string | undefined, installation: string, applied: number) =>
      boot === bootId && installation === installId && applied === revision,
    close: () => {
      clearTimeout(timer);
    },
    view() {
      timer.refresh();
      return { bootId, ...window.snapshot(), sampleMilliseconds, reportMilliseconds, leaseMilliseconds };
    },
    receive(value: unknown, inverted: () => boolean | null) {
      if (value === undefined) return session;
      const fields = new Fields(value, "debug").exact("session", "bootId", "samples");
      if (fields.string("session") === session && fields.string("bootId") === bootId)
        window.append(fields.list("samples"), inverted());
      return session;
    },
  };
}

/** Only a viewer may renew the lease. Reports cannot revive an expired capture. */
export class PicoDebug {
  readonly #active = new Map<string, ReturnType<typeof lease>>();
  constructor(private readonly store: HealthStore) {}
  retire(id: string) {
    this.#active.get(id)?.close();
    this.#active.delete(id);
  }
  close() {
    for (const id of this.#active.keys()) this.retire(id);
  }
  view(id: string) {
    const device = this.store.get(id);
    const config = this.store.configurations.get(id);
    if (!config || !online(device) || !device.latest) throw new HealthError(409, "Waiting for a connected Pico");
    const { revision, installId, appliedRevision } = config;
    if (appliedRevision !== revision) throw new HealthError(409, "Waiting for saved connections to apply");
    const previous = this.#active.get(id);
    const boot = device.latest.bootId;
    if (previous?.matches(boot, installId, revision)) return previous.view();
    this.retire(id);
    const next = lease(boot, installId, revision, () => {
      if (this.#active.get(id) === next) this.#active.delete(id);
    });
    this.#active.set(id, next);
    return next.view();
  }
  report(id: string, value: unknown, installId: string, revision: number) {
    const lease = this.#active.get(id);
    if (!lease) return null;
    const reporter = requireReporter(this.store.get(id));
    if (!lease.matches(reporter.latest?.bootId, installId, revision)) return null;
    return lease.receive(value, () => this.store.fan.forDevice(reporter)?.report.inverted ?? capture.inverted);
  }
}
