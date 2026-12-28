import config from "../config.json" with { type: "json" };
import written from "../inventory.json" with { type: "json" };
import { ReportCache } from "./cache.ts";
import { parseInventory, runChecks, type Probe } from "./checks.ts";
import { serve } from "./http.ts";
import { sshBanner } from "./ssh.ts";

const inventory = parseInventory(written);
const cache = new ReportCache(config.reportTtlSeconds, Date.now);

interface Env {
  HUB_PASSWORD: string | undefined;
}

function network(env: Env): Probe {
  return {
    fetch: (url, init) => fetch(url, { ...init, headers: { "User-Agent": config.userAgent, ...init.headers } }),
    sshBanner,
    password: env.HUB_PASSWORD ?? "",
    now: Date.now,
  };
}

export default {
  fetch(request, env, ctx) {
    return serve(request, config.reportTtlSeconds, (origin) =>
      cache.read(origin, caches.default, ctx, () => runChecks(network(env), inventory)),
    );
  },
} satisfies ExportedHandler<Env>;
