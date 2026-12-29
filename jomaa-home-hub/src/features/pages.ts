import { hostname, networkInterfaces } from "node:os";
import { HttpError, readBody } from "../http/message.js";
import { Entry, type Router } from "../http/router.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { settings } from "../settings.js";
import type { Clicks } from "../clicks.js";
import { pages } from "../web.js";

export class PageRoutes {
  constructor(
    private readonly matter: Pick<MatterAdmin, "ready">,
    private readonly clicks: Pick<Clicks, "record" | "counts">,
  ) {}
  register(router: Router) {
    const publicPages = router.json(Entry.Public);
    publicPages.get("/healthz", () => ({ ok: true, matterConnected: this.matter.ready }));
    router.json(Entry.Owner).get("/api/host", ({ res }) => {
      res.setHeader("Cache-Control", "no-store");
      const addresses = [];
      for (const [network, entries] of Object.entries(networkInterfaces())) {
        for (const { family, internal, address } of entries ?? []) {
          if (family === "IPv4" && !internal) addresses.push({ interface: network, address });
        }
      }
      return { hostname: hostname(), addresses };
    });
    publicPages.get("/api/prefetch", ({ principal }) => {
      const counts = this.clicks.counts();
      const open = pages
        .filter((page) => !principal || page.access.permits(principal))
        .map(({ path, assets }) => ({ path, assets, clicks: counts.get(path) ?? 0 }))
        .sort((a, b) => b.clicks - a.clicks);
      return { concurrency: settings.prefetch.concurrency, pages: open };
    });
    publicPages.post("/api/clicks", async ({ req }) => {
      const path = (await readBody(req)).exact("path").string("path");
      if (!path || !pages.some((page) => page.path === path)) throw new HttpError(404, "unknown page");
      this.clicks.record(path);
      return { ok: true };
    });
  }
}
