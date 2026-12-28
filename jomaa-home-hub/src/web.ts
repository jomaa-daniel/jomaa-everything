import type { IncomingMessage, ServerResponse } from "node:http";
import { landingPage } from "./domain-settings.js";
import { WebResources } from "./browser-assets/resources.js";
export type { Page } from "./browser-assets/resources.js";
export type { PageAccess } from "./browser-assets/catalog.js";

const site = new WebResources();
export const pages = site.pages;

/** Whether an If-None-Match header names the entity tag, comparing weakly. */
function matches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  return header.split(",").some((tag) => {
    const trimmed = tag.trim();
    return trimmed === "*" || trimmed.replace(/^W\//, "") === etag;
  });
}

/** Serves the hub's public pages and their assets by path, revalidated by entity tag. */
export function serveWeb(req: IncomingMessage, res: ServerResponse): boolean {
  const path = new URL(req.url ?? "/", "http://hub").pathname;
  if (path === "/" && (req.method === "GET" || req.method === "HEAD")) {
    const destination = landingPage(req.headers.host);
    res.writeHead(302, { Location: destination, "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  const resource = site.resource(path);
  if (!resource) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return true;
  }
  const caching = { "Cache-Control": "no-cache", ETag: resource.etag };
  if (matches(req.headers["if-none-match"], resource.etag)) {
    res.writeHead(304, caching);
    res.end();
    return true;
  }
  res.writeHead(200, {
    ...caching,
    "Content-Type": resource.type,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": path.startsWith("/cameras")
      ? "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; worker-src blob:; font-src 'self' data:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
      : "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  res.end(req.method === "HEAD" ? undefined : resource.body);
  return true;
}
