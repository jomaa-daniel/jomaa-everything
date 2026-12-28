import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runtime, readRuntime } from "./runtime-settings.js";

test("runtime settings are documented and reject unsafe paths or invalid deadlines", () => {
  const doc = readFileSync(new URL("../config/runtime.md", import.meta.url), "utf8");
  for (const name of Object.keys(runtime)) assert.ok(doc.includes("`" + name + "`"), name);
  assert.throws(() => readRuntime({ ...runtime, layout: "../outside" }));
  assert.throws(() => readRuntime({ ...runtime, headersTimeoutMs: runtime.requestTimeoutMs + 1 }));
  assert.throws(() => readRuntime({ ...runtime, bodyBytes: 0 }));
});
