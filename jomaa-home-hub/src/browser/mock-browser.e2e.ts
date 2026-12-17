import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { MockBrowser } from "./mock-browser.js";

test("browser networking uses overrides and never forwards undeclared or off-origin requests", async () => {
  let reachedOutside = false;
  const outside = createServer((_req, res) => {
    reachedOutside = true;
    res.writeHead(200).end();
  });
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
  const outsideUrl = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/api/fixture`;
  try {
    const session = await MockBrowser.open({
      path: "/fixture",
      serveWeb: (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" }).end("<title>Mock networking</title>");
        return true;
      },
      modules: [
        {
          name: "inventory",
          routes: [
            { path: "/api/fixture", respond: () => ({ json: { value: "baseline" } }) },
            { path: "/api/other", respond: () => ({ json: { value: "independent" } }) },
          ],
        },
      ],
    });
    try {
      session.network.use({
        name: "override",
        routes: [{ path: "/api/fixture", respond: () => ({ json: { value: "override" } }) }],
      });
      const values = await session.page.evaluate(async (external) => {
        const override: unknown = await (await fetch("/api/fixture")).json();
        const other: unknown = await (await fetch("/api/other")).json();
        const unmocked = (await fetch("/api/unknown")).status;
        const blocked = await fetch(external).then(
          () => false,
          () => true,
        );
        return { override, other, unmocked, blocked };
      }, outsideUrl);
      assert.deepEqual(values, {
        override: { value: "override" },
        other: { value: "independent" },
        unmocked: 501,
        blocked: true,
      });
      assert.equal(reachedOutside, false);
    } finally {
      await assert.rejects(() => session.close(), /unexpected networking/);
    }
  } finally {
    outside.close();
  }
});
