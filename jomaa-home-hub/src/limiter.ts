import { runtime } from "./runtime-settings.js";
export * from "./http/proxy.js";
export class LoginLimiter {
  readonly perClient = runtime.loginFailures;
  readonly global = runtime.globalFailures;
  readonly windowMs = runtime.loginWindowMs;
  now: () => number = Date.now;

  #clients = new Map<string, number[]>();
  #all: number[] = [];

  /** Whether client may try a password now, and if not, how many ms until it may. */
  allow(client: string): { ok: boolean; waitMs: number } {
    const now = this.now();
    this.#all = this.#recent(this.#all, now);
    const mine = this.#recent(this.#clients.get(client) ?? [], now);
    if (mine.length === 0) {
      this.#clients.delete(client);
    } else {
      this.#clients.set(client, mine);
    }
    const first = (times: number[]) => (times[0] ?? now) + this.windowMs - now;
    if (mine.length >= this.perClient) {
      return { ok: false, waitMs: first(mine) };
    }
    if (mine.length > 0 && this.#all.length >= this.global) {
      return { ok: false, waitMs: first(this.#all) };
    }
    return { ok: true, waitMs: 0 };
  }

  /**
   * Checks allow() and, when allowed, counts the attempt as a failure before
   * the password is checked, so concurrent attempts can't all pass allow().
   * Call the returned function with true once the password proved right.
   */
  begin(client: string): { ok: true; finish: (passed: boolean) => void } | { ok: false; waitMs: number } {
    const verdict = this.allow(client);
    if (!verdict.ok) return { ok: false, waitMs: verdict.waitMs };
    const at = this.#record(client);
    return {
      ok: true,
      finish: (passed) => {
        if (!passed) return;
        this.#clients.delete(client);
        const index = this.#all.indexOf(at);
        if (index >= 0) this.#all.splice(index, 1);
      },
    };
  }

  /** Records a wrong password from client. */
  fail(client: string): void {
    this.#record(client);
  }

  /** Clears client's failures after a correct password. */
  succeed(client: string): void {
    this.#clients.delete(client);
  }

  #record(client: string): number {
    const now = this.now();
    this.#clients.set(client, [...this.#recent(this.#clients.get(client) ?? [], now), now]);
    this.#all = [...this.#recent(this.#all, now), now];
    // Keep memory bounded if many addresses each fail once.
    if (this.#clients.size > runtime.limiterClients) {
      for (const [c, times] of this.#clients) {
        if (this.#recent(times, now).length === 0) {
          this.#clients.delete(c);
        }
      }
    }
    return now;
  }

  #recent(times: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    return times.filter((t) => t > cutoff);
  }
}
