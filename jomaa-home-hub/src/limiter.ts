import { runtime } from "./runtime-settings.js";
export * from "./http/proxy.js";

class FailureWindow {
  readonly #entries = new Set<{ expires: number }>();
  add(expires: number) {
    const ticket = { expires };
    this.#entries.add(ticket);
    return () => this.#entries.delete(ticket);
  }
  trim(now: number) {
    for (const item of this.#entries) {
      if (item.expires > now) break;
      this.#entries.delete(item);
    }
    return this.#entries.size;
  }
  delay(now: number, limit: number) {
    if (this.trim(now) < limit) return 0;
    const first = this.#entries.values().next();
    return first.done ? 0 : first.value.expires - now;
  }
}

type Admission = { ok: true; finish: (success: boolean) => void } | { ok: false; waitMs: number };
export class LoginLimiter {
  readonly perClient = runtime.loginFailures;
  readonly global = runtime.globalFailures;
  readonly windowMs = runtime.loginWindowMs;
  now: () => number = Date.now;
  readonly #clients = new Map<string, FailureWindow>();
  readonly #total = new FailureWindow();

  #delay(client: string, time: number) {
    const history = this.#clients.get(client);
    if (!history) return 0;
    if (!history.trim(time)) {
      this.succeed(client);
      return 0;
    }
    return history.delay(time, this.perClient) || this.#total.delay(time, this.global);
  }

  allow(client: string) {
    const waitMs = this.#delay(client, this.now());
    return { ok: waitMs === 0, waitMs };
  }

  /** Reserve a slot until this particular password check has settled. */
  begin(client: string): Admission {
    const time = this.now();
    const waitMs = this.#delay(client, time);
    if (waitMs) return { ok: false, waitMs };
    const release = this.#reserve(client, time);
    let pending = true;
    return {
      ok: true,
      finish: (success) => {
        if (!pending) return;
        pending = false;
        if (success) release();
      },
    };
  }
  fail(client: string) {
    this.#reserve(client, this.now());
  }
  succeed(client: string) {
    this.#clients.delete(client);
  }
  #reserve(client: string, time: number) {
    const expires = time + this.windowMs;
    if (this.#clients.size >= runtime.limiterClients) {
      for (const [id, bucket] of this.#clients) if (!bucket.trim(time)) this.succeed(id);
    }
    const history = this.#clients.get(client) ?? new FailureWindow();
    history.trim(time);
    history.add(expires);
    this.#clients.set(client, history);
    this.#total.trim(time);
    const remove = this.#total.add(expires);
    return () => {
      remove();
      if (this.#clients.get(client) === history) this.succeed(client);
    };
  }
}
