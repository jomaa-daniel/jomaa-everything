import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const implementations = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(
  (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.startsWith("browser/"),
);
const imports = new Map(
  implementations.map((name) => {
    const code = readFileSync(join(source, name), "utf8");
    const targets = ts
      .preProcessFile(code, true, true)
      .importedFiles.map(({ fileName }) => fileName)
      .filter((p) => p.startsWith("."))
      .map((p) => normalize(join(dirname(name), p)).replace(/\.js$/, ".ts"));
    return [name, targets] as const;
  }),
);

test("layout rules remain independent of HTTP and the application has one entry point", () => {
  const edges: string[] = [];
  for (const [from, dependencies] of imports) {
    if (from.startsWith("layout/"))
      for (const target of dependencies) {
        if (/^(features|http)\//.test(target)) edges.push(from + " → " + target);
      }
  }
  assert.deepEqual(edges, []);
  assert.ok(imports.get("api.ts")?.includes("features/management.ts"));
  assert.ok(imports.get("startup/runtime.ts")?.includes("api.ts"));
  assert.deepEqual(
    implementations.filter((name) => name.endsWith("/api.ts") || name === "api.ts"),
    ["api.ts"],
  );
});
