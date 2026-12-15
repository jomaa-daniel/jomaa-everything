import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { TLSSocket } from "node:tls";

/**
 * Slows password guessing once the hub is reachable from the internet. Each
 * client gets a few failed sign-ins per window. Once all clients together use
 * up a larger budget, every client that already failed in the window waits,
 * while a client without failures still gets its first try.
 */
export class LoginLimiter {
  readonly perClient = 5;
  readonly global = 50;
  readonly windowMs = 15 * 60 * 1000;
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
    if (this.#clients.size > 10_000) {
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

function isLoopback(address: string): boolean {
  const v4 = address.startsWith("::ffff:") ? address.slice(7) : address;
  return (isIP(v4) === 4 && v4.startsWith("127.")) || address === "::1";
}

/**
 * Whether the request came from this machine, which is where cloudflared
 * runs. Only then are Cloudflare's forwarding headers trusted; from anywhere
 * else they could be forged.
 */
export function fromLocalProxy(req: IncomingMessage): boolean {
  return isLoopback(req.socket.remoteAddress ?? "");
}

/**
 * The caller's address: Cloudflare's CF-Connecting-IP when the request came
 * through the local tunnel, otherwise the connection's address.
 */
export function clientIP(req: IncomingMessage): string {
  const forwarded = req.headers["cf-connecting-ip"];
  if (fromLocalProxy(req) && typeof forwarded === "string" && isIP(forwarded) !== 0) {
    return forwarded;
  }
  return req.socket.remoteAddress ?? "";
}

/**
 * Whether the request came through the Cloudflare tunnel: from the local
 * proxy, carrying the client address Cloudflare adds to every request.
 */
export function throughTunnel(req: IncomingMessage): boolean {
  return fromLocalProxy(req) && typeof req.headers["cf-connecting-ip"] === "string";
}

/**
 * The scheme the visitor used to reach Cloudflare, from the CF-Visitor header
 * of a request through the local tunnel, or null when there is none.
 */
export function visitorScheme(req: IncomingMessage): "http" | "https" | null {
  const header = req.headers["cf-visitor"];
  if (!fromLocalProxy(req) || typeof header !== "string") return null;
  try {
    const scheme: unknown = (JSON.parse(header) as { scheme?: unknown }).scheme;
    return scheme === "http" || scheme === "https" ? scheme : null;
  } catch {
    return null;
  }
}

/**
 * Whether the client reached the hub over HTTPS, either directly or through
 * the tunnel, which terminates TLS at Cloudflare.
 */
export function isHTTPS(req: IncomingMessage): boolean {
  return req.socket instanceof TLSSocket || visitorScheme(req) === "https";
}
