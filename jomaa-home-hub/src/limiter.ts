import { runtime } from "./runtime-settings.js";
export * from "./http/proxy.js";

type Admission = { ok: true; finish: (success: boolean) => void } | { ok: false; waitMs: number };
type Attempt = { expires: number };
type Attempts = Set<Attempt>;

/** Tickets expire in insertion order. A completed attempt can remove only its own ticket. */
function oldest(attempts: Attempts, now: number) {
  for (const ticket of attempts) {
    if (ticket.expires > now) return ticket.expires - now;
    attempts.delete(ticket);
  }
  return 0;
}

export class LoginLimiter {
  readonly perClient = runtime.loginFailures;
  readonly global = runtime.globalFailures;
  readonly windowMs = runtime.loginWindowMs;
  now: () => number = Date.now;
  readonly #clients = new Map<string, Attempts>();
  readonly #total: Attempts = new Set();

  #delay(client: string, now: number) {
    const attempts = this.#clients.get(client);
    if (!attempts) return 0;
    const wait = oldest(attempts, now);
    if (!wait) {
      this.succeed(client);
      return 0;
    }
    if (attempts.size >= this.perClient) return wait;
    const globalWait = oldest(this.#total, now);
    return this.#total.size >= this.global ? globalWait : 0;
  }
  allow(client: string) {
    const waitMs = this.#delay(client, this.now());
    return { ok: waitMs === 0, waitMs };
  }
  begin(client: string): Admission {
    const now = this.now();
    const waitMs = this.#delay(client, now);
    if (waitMs) return { ok: false, waitMs };
    return { ok: true, finish: this.#reserve(client, now) };
  }
  fail(client: string) {
    this.#reserve(client, this.now());
  }
  succeed(client: string) {
    this.#clients.delete(client);
  }
  #reserve(client: string, now: number) {
    if (this.#clients.size >= runtime.limiterClients) {
      for (const [id, history] of this.#clients) if (!oldest(history, now)) this.succeed(id);
    }
    const previous = this.#clients.get(client);
    const history = previous && oldest(previous, now) ? previous : new Set<Attempt>();
    oldest(this.#total, now);
    const ticket = { expires: now + this.windowMs };
    this.#clients.set(client, history.add(ticket));
    this.#total.add(ticket);
    let pending = true;
    return (success: boolean) => {
      if (!pending) return;
      pending = false;
      if (!success) return;
      this.#total.delete(ticket);
      if (this.#clients.get(client) === history) this.succeed(client);
    };
  }
}
