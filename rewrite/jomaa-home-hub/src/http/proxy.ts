import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { TLSSocket } from "node:tls";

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
