import assert from "node:assert/strict";
import { test } from "node:test";
import config from "../config.json" with { type: "json" };
import { ReportCache } from "./cache.ts";
import { serve } from "./http.ts";
import { reportPath } from "./page.ts";
import { isReport, Status, type Report } from "./report.ts";
import fixture from "./inventory.fixture.json" with { type: "json" };

const origin = `https://${fixture.webhook}`;
const ttl = config.reportTtlSeconds;
const checkedAt = Date.now();
const report: Report = { checkedAt, status: Status.Working, results: [] };

test("unsupported request methods and paths do not run checks", async () => {
  const refuse = async (): Promise<Report> => assert.fail("unexpected probe");
  const disallowed = await serve(new Request(origin, { method: "POST" }), ttl, refuse);
  assert.equal(disallowed.status, 405);
  assert.equal(disallowed.headers.get("Allow"), "GET, HEAD");
  assert.equal((await serve(new Request(origin + "/__report"), ttl, refuse)).status, 404);
});

test("report JSON and HEAD expose the same failure status and private cache policy", async () => {
  const read = async () => ({ ...report, status: Status.Failed });
  const url = origin + reportPath;
  const response = await serve(new Request(url), ttl, read);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), await read());
  const head = await serve(new Request(url, { method: "HEAD" }), ttl, read);
  assert.equal(head.status, response.status);
  assert.equal(head.headers.get("cache-control"), "no-store");
  assert.equal(head.headers.get("content-type"), "application/json");
  assert.equal(head.body, null);
});

test("stored reports must match their results", () => {
  assert.ok(isReport(report));
  assert.ok(!isReport({ ...report, status: Status.Failed }));
  assert.ok(!isReport({ ...report, results: [null] }));
});

test("stale, malformed and cross-origin entries cannot satisfy a fresh request", async () => {
  let now = checkedAt;
  const reports = new ReportCache(ttl, () => now);
  const disk = new Map<string, string>();
  const cache = {
    async match(input: RequestInfo | URL) {
      const body = disk.get(String(input));
      return body === undefined ? undefined : new Response(body);
    },
    async put(key: RequestInfo | URL, response: Response) {
      disk.set(String(key), await response.text());
    },
  };
  const writes: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (write: Promise<unknown>) => {
      writes.push(write);
    },
  };
  const collect = async () => ({ ...report, checkedAt: now });
  const refuse = async (): Promise<Report> => assert.fail("report was still valid");
  const first = await reports.read(origin, cache, ctx, collect);
  assert.equal(await reports.read(origin, cache, ctx, refuse), first);
  await Promise.all(writes);
  assert.deepEqual(await new ReportCache(ttl, () => now).read(origin, cache, ctx, refuse), first);

  const other = `https://${fixture.nodes[0]!.hostname}`;
  disk.set(other + "/__report", "{");
  const second = await reports.read(other, cache, ctx, collect);
  assert.notEqual(second, first);
  now += ttl * 1000;
  const fresh = await reports.read(origin, cache, ctx, collect);
  assert.equal(fresh.checkedAt, now);
  await Promise.all(writes);
  assert.equal(writes.length, 3);
});
