import type { IncomingMessage } from "node:http";
import { isIP, isIPv4 } from "node:net";
import { TLSSocket } from "node:tls";
import { isObject, parseJson } from "../json.js";

export enum VisitorScheme {
  Plain = "http",
  Secure = "https",
}
export function fromLocalProxy(request: IncomingMessage) {
  const address = request.socket.remoteAddress ?? "";
  const v4 = address.replace(/^::ffff:/, "");
  return address === "::1" || (isIPv4(v4) && v4.startsWith("127."));
}
function visitor(req: IncomingMessage) {
  if (!fromLocalProxy(req)) return;
  const address = req.headers["cf-connecting-ip"];
  return typeof address === "string" ? address : undefined;
}
export function throughTunnel(req: IncomingMessage) {
  return visitor(req) !== undefined;
}
export function clientIP(req: IncomingMessage) {
  const address = visitor(req);
  return address && isIP(address) ? address : (req.socket.remoteAddress ?? "");
}
export function visitorScheme(req: IncomingMessage) {
  const metadata = req.headers["cf-visitor"];
  if (typeof metadata === "string" && fromLocalProxy(req)) {
    try {
      const fields = parseJson(metadata);
      if (isObject(fields)) return Object.values(VisitorScheme).find((s) => s === fields["scheme"]) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}
export function isHTTPS(req: IncomingMessage) {
  return visitorScheme(req) === VisitorScheme.Secure || req.socket instanceof TLSSocket;
}
