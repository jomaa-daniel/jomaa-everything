import type { IncomingMessage, ServerResponse } from "node:http";
import { landingPage } from "./domain-settings.js";
import { WebResources } from "./browser-assets/resources.js";
export type { Page } from "./browser-assets/resources.js";
export type { PageAccess } from "./browser-assets/catalog.js";

const site = new WebResources();
export const pages = site.pages;

function contentPolicy(path: string) {
  const cameras = path.startsWith("/cameras");
  const media = cameras
    ? " media-src 'self' blob:; worker-src blob:; font-src 'self' data:; img-src 'self' data: blob:;"
    : "";
  const styles = cameras ? " 'unsafe-inline'" : "";
  return `default-src 'self'; script-src 'self'; style-src 'self'${styles}; connect-src 'self';${media} frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}

function matches(header: string | undefined, etag: string) {
  return header?.split(",").some((item) => {
    const token = item.trim();
    return token === "*" || token === etag || token === "W/" + etag;
  });
}

export function serveWeb(req: IncomingMessage, res: ServerResponse): boolean {
  const path = new URL(req.url ?? "/", "http://hub").pathname;
  const read = req.method === "GET" || req.method === "HEAD";
  if (path === "/" && read) {
    res.writeHead(302, { Location: landingPage(req.headers.host), "Cache-Control": "no-store" }).end();
    return true;
  }
  const resource = site.resource(path);
  if (!resource) return false;
  const { etag, type, body } = resource;
  const cache = { "Cache-Control": "no-cache", ETag: etag };
  if (!read) res.writeHead(405, { Allow: "GET, HEAD" }).end();
  else if (matches(req.headers["if-none-match"], etag)) res.writeHead(304, cache).end();
  else {
    res.writeHead(200, {
      ...cache,
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": contentPolicy(path),
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }
  return true;
}
