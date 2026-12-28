import type { IncomingMessage } from "node:http";
import { isIPv4, isIP } from "node:net";
import { TLSSocket } from "node:tls";
import { isObject, parseJson } from "../json.js";

export function fromLocalProxy({ socket }: IncomingMessage) {
  const peer = socket.remoteAddress;
  if (!peer) return false;
  if (peer === "::1") return true;
  const address = peer.replace(/^::ffff:/, "");
  return address.startsWith("127.") && isIPv4(address);
}

/** Only a connection from the local proxy can supply visitor metadata. */
function forwarded(request: IncomingMessage, header: "cf-connecting-ip" | "cf-visitor") {
  if (!fromLocalProxy(request)) return;
  const value = request.headers[header];
  return typeof value === "string" ? value : undefined;
}

export function clientIP(request: IncomingMessage) {
  const visitor = forwarded(request, "cf-connecting-ip");
  return visitor && isIP(visitor) ? visitor : (request.socket.remoteAddress ?? "");
}

export function throughTunnel(request: IncomingMessage) {
  return forwarded(request, "cf-connecting-ip") !== undefined;
}

export function visitorScheme(request: IncomingMessage): "http" | "https" | null {
  const raw = forwarded(request, "cf-visitor");
  if (!raw) return null;
  try {
    const metadata = parseJson(raw);
    if (isObject(metadata)) {
      const scheme = metadata["scheme"];
      if (scheme === "http" || scheme === "https") return scheme;
    }
  } catch {
    return null;
  }
  return null;
}
export function isHTTPS(req: IncomingMessage) {
  return req.socket instanceof TLSSocket || visitorScheme(req) === "https";
}
