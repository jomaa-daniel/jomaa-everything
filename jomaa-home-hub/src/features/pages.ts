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
    const open = [];
    for (const { access, path, assets } of pages) {
      if (principal && !access.permits(principal)) continue;
      open.push({ path, assets, clicks: counts.get(path) ?? 0 });
    }
    open.sort((left, right) => right.clicks - left.clicks);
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
function ipv4Addresses() {
  const publicAddresses: { interface: string; address: string }[] = [];
  for (const [network, addresses] of Object.entries(networkInterfaces())) {
    for (const { family, internal, address } of addresses ?? []) {
      if (family === "IPv4" && !internal) publicAddresses.push({ interface: network, address });
    }
  }
  return publicAddresses;
}
