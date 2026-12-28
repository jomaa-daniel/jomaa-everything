import { hostname, networkInterfaces } from "node:os";
import { HttpError, writeJSON, readBody } from "../http/message.js";
import { Entry, type RequestContext, type Router } from "../http/router.js";
import { type MatterAdmin } from "../matter/nodes.js";
import { settings } from "../settings.js";
import { type Clicks } from "../clicks.js";
import { pages } from "../web.js";

export class PageRoutes {
  constructor(
    private readonly matter: MatterAdmin,
    private readonly clicks: Clicks,
  ) {}

  register(routes: Router) {
    routes.get("/healthz", Entry.Public, (context) => {
      this.#health(context);
    });
    routes.get("/api/host", Entry.Owner, (context) => {
      this.#host(context);
    });
    routes.get("/api/prefetch", Entry.Public, (context) => {
      this.#prefetch(context);
    });
    routes.post("/api/clicks", Entry.Public, (context) => this.#click(context));
  }

  #health({ res }: RequestContext): void {
    writeJSON(res, 200, { ok: true, matterConnected: this.matter.ready });
  }

  #host({ res }: RequestContext): void {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { hostname: hostname(), addresses: ipv4Addresses() });
  }

  #prefetch({ res, principal }: RequestContext): void {
    const counts = this.clicks.counts();
    const open = pages
      .filter((page) => principal === null || page.access.permits(principal))
      .map((page) => ({ path: page.path, clicks: counts.get(page.path) ?? 0, assets: page.assets }))
      .sort((a, b) => b.clicks - a.clicks);
    writeJSON(res, 200, { concurrency: settings.prefetch.concurrency, pages: open });
  }

  async #click({ req, res }: RequestContext): Promise<void> {
    const path = (await readBody(req)).only("path").required("path").string("path");
    const page = pages.find((candidate) => candidate.path === path);
    if (page === undefined) throw new HttpError(404, "unknown page");
    this.clicks.record(page.path);
    writeJSON(res, 200, { ok: true });
  }
}
function ipv4Addresses(): { interface: string; address: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter((entry) => entry.family === "IPv4" && !entry.internal)
      .map((entry) => ({ interface: name, address: entry.address })),
  );
}
