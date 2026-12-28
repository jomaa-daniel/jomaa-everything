import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("Lights feedback settings are documented positive milliseconds", () => {
  const panel = new URL("../../jomaa-static-pages/device-panel/", import.meta.url);
  const config = JSON.parse(readFileSync(new URL("haptics.json", panel), "utf8"));
  const docs = readFileSync(new URL("haptics.md", panel), "utf8");
  assert.ok(Number.isSafeInteger(config.tapMilliseconds) && config.tapMilliseconds > 0);
  for (const key of Object.keys(config)) assert.ok(docs.includes("`" + key + "`"));
});
