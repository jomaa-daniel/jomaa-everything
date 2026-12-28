/** Serve the same browser scenarios with either complete hub build. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    baseline: { type: "string" },
    output: { type: "string" },
    "baseline-only": { type: "boolean" },
    "candidate-only": { type: "boolean" },
  },
});
assert.ok(values.baseline && values.output, "Supply --baseline <built hub directory> --output <new directory>");
assert.ok(!(values["baseline-only"] && values["candidate-only"]), "Select at most one side");
const baseline = realpathSync(values.baseline);
const candidate = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const build = (root) => realpathSync(join(root, "dist"));
assert.notEqual(build(baseline), build(candidate), "The baseline must be a separate build");
const output = resolve(values.output);
mkdirSync(output, { mode: 0o700 });

function run(root, args, extra = {}) {
  const env = { ...process.env };
  for (const name of [
    "JOMAA_VISUAL_WEB_ENTRY",
    "JOMAA_VISUAL_OUTPUT",
    "JOMAA_UI_SCREENSHOTS",
    "PICO_SCREENSHOT_DIR",
    "JOMAA_COMPARISON_HUB",
  ])
    delete env[name];
  const proc = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...env, ...extra },
    stdio: "inherit",
  });
  if (proc.error) throw proc.error;
  assert.equal(proc.status, 0, `Failed in ${root}: ${args.join(" ")}`);
}

function exercise(root, destination) {
  mkdirSync(destination);
  // Sibling imports resolve against the selected hub's real API, storage and browser assets.
  const suite = mkdtempSync(join(build(root), "parity-"));
  try {
    cpSync(join(build(baseline), "browser"), suite, { recursive: true });
    run(root, ["--test", "--test-concurrency=1", join(suite, "*.e2e.js")], {
      PICO_SCREENSHOT_DIR: join(destination, "pico"),
    });
  } finally {
    rmSync(suite, { recursive: true, force: true });
  }
  for (const mode of ["capture", "challenge"]) {
    run(candidate, ["--test", "dist/browser/ui-visual.js"], {
      JOMAA_VISUAL_WEB_ENTRY: join(build(root), "web.js"),
      JOMAA_VISUAL_OUTPUT: join(destination, mode),
      JOMAA_VISUAL_MODE: mode,
    });
  }
}

const before = join(output, "baseline");
const after = join(output, "candidate");
if (!values["candidate-only"]) exercise(baseline, before);
if (!values["baseline-only"]) exercise(candidate, after);
if (!values["baseline-only"] && !values["candidate-only"]) {
  run(candidate, ["scripts/storage-parity.mjs", baseline, candidate]);
  run(candidate, ["--test", "dist/browser/switch.e2e.js"], { JOMAA_COMPARISON_HUB: baseline });
  const differences = [];
  for (const mode of ["capture", "challenge"]) {
    const read = (dir, name) => readFileSync(join(dir, mode, name));
    const manifest = (dir) => JSON.parse(read(dir, "manifest.json").toString());
    const names = manifest(before);
    assert.ok(names.length && new Set(names).size === names.length);
    assert.deepEqual(names, manifest(after));
    for (const name of names) {
      if (!read(before, name).equals(read(after, name))) differences.push(join(mode, name));
    }
    console.log(`Compared ${names.length} ${mode} images`);
  }
  assert.deepEqual(differences, [], "Review the listed screenshot differences before cutover");
}
