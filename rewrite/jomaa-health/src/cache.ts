import { isReport, type Report } from "./report.ts";

const reportCachePath = "/__report";

export class ReportCache {
  #latest: { key: string; report: Report } | undefined;
  readonly #ttl: number;
  readonly #now: () => number;

  constructor(ttlSeconds: number, now: () => number) {
    this.#ttl = ttlSeconds;
    this.#now = now;
  }

  #current(report: Report) {
    const age = this.#now() - report.checkedAt;
    return age >= 0 && age < this.#ttl * 1000;
  }

  async read(
    origin: string,
    cache: Pick<Cache, "match" | "put">,
    ctx: Pick<ExecutionContext, "waitUntil">,
    run: () => Promise<Report>,
  ): Promise<Report> {
    const key = new URL(reportCachePath, origin).href;
    if (this.#latest?.key === key && this.#current(this.#latest.report)) return this.#latest.report;
    const cached = await cache.match(key);
    if (cached) {
      const stored: unknown = await cached.json().catch(() => null);
      if (isReport(stored) && this.#current(stored)) {
        this.#latest = { key, report: stored };
        return stored;
      }
    }
    const report = await run();
    this.#latest = { key, report };
    const headers = { "Content-Type": "application/json", "Cache-Control": `max-age=${this.#ttl}` };
    ctx.waitUntil(cache.put(key, new Response(JSON.stringify(report), { headers })));
    return report;
  }
}
