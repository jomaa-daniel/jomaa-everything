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

test("each host can use the shared services without loading the other host's routes", () => {
  const edges: string[] = [];
  for (const [from, dependencies] of imports) {
    for (const target of dependencies) {
      if (from.startsWith("production/")) {
        if (/^(api\.ts$|features\/|access\/policy\.ts$|health\/http\.ts$)/.test(target))
          edges.push(from + " → " + target);
      } else if (!from.startsWith("startup/") && target.startsWith("production/")) edges.push(from + " → " + target);
      if (from.startsWith("layout/") && /^(features|http|production)\//.test(target)) edges.push(from + " → " + target);
    }
  }
  assert.ok(imports.get("api.ts")?.includes("features/management.ts"));
  assert.ok(imports.get("production/api.ts")?.includes("http/layout.ts"));
  assert.deepEqual(edges, []);
});
