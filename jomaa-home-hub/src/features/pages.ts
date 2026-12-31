import { hostname, networkInterfaces } from "node:os";
import type { Clicks } from "../clicks.js";
import { settings } from "../settings.js";
import { pages } from "../web.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { Entry, type Router } from "../http/router.js";
import { HttpError, readBody } from "../http/message.js";

function addresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, links]) =>
    (links ?? [])
      .filter((link) => !link.internal && link.family === "IPv4")
      .map((link) => ({ interface: name, address: link.address })),
  );
}
export class PageRoutes {
  constructor(
    private readonly radio: Pick<MatterAdmin, "ready">,
    private readonly links: Pick<Clicks, "record" | "counts">,
  ) {}
  register(routes: Router) {
    const publicSite = routes.json(Entry.Public);
    publicSite.get("/healthz", () => ({ ok: true, matterConnected: this.radio.ready }));
    const owner = routes.json(Entry.Owner, "/api", { noStore: true });
    owner.get("/host", () => ({ addresses: addresses(), hostname: hostname() }));
    publicSite.get("/api/prefetch", ({ principal }) => {
      const scores = this.links.counts(),
        available = [];
      for (const { path, assets, access } of pages) {
        if (!principal || access.permits(principal)) available.push({ path, assets, clicks: scores.get(path) ?? 0 });
      }
      available.sort((first, second) => second.clicks - first.clicks);
      return { pages: available, concurrency: settings.prefetch.concurrency };
    });
    publicSite.post("/api/clicks", async ({ req }) => {
      const body = await readBody(req);
      const path = body.exact("path").string("path");
      const page = pages.find((item) => item.path === path);
      if (!page) throw new HttpError(404, "unknown page");
      this.links.record(page.path);
      return { ok: true };
    });
  }
}
