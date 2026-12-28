import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cpSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { assetFiles, pageFiles, panelFiles } from "../dist/browser-assets/catalog.js";
import { picoHeader } from "../dist/pico-wiring.js";

const hub = new URL("../", import.meta.url);
const panel = new URL("../jomaa-static-pages/device-panel/", hub);
const output = new URL("dist/web/", hub);
mkdirSync(output, { recursive: true });
const read = (url) => JSON.parse(readFileSync(url, "utf8"));
const externals = {
  name: "public-assets",
  setup(plugin) {
    plugin.onResolve({ filter: /^[/]/ }, ({ path, kind }) => {
      if (kind === "entry-point") return;
      if (!Object.hasOwn(assetFiles, path)) throw new Error("Unregistered browser import " + path);
      return { path, external: true };
    });
  },
};
const files = new Set([...Object.values(pageFiles), ...Object.values(assetFiles)].map(([file]) => file));
const generated = new Map([
  [
    "prototype-config.js",
    `export const layout = ${JSON.stringify(read(new URL("prototype-board.json", hub)))};\nexport const header = ${JSON.stringify(picoHeader)};\n`,
  ],
  ["lights-config.mjs", `export default ${JSON.stringify(read(new URL("config.json", panel)))};\n`],
]);
const player = spawnSync("python3", [fileURLToPath(new URL("../jomaa-cameras/build.py", hub)), "--player"], {
  stdio: "inherit",
});
if (player.status !== 0) process.exit(player.status ?? 1);
const vendor = read(new URL("../jomaa-cameras/config.json", hub)).player.assets.map((asset) =>
  asset.file.split("/").at(-1),
);
const entries = {};
for (const file of files) {
  const destination = new URL(file, output);
  if (vendor.includes(file)) continue;
  if (generated.has(file)) {
    writeFileSync(destination, generated.get(file));
    continue;
  }
  const input = Object.hasOwn(panelFiles, file)
    ? new URL(panelFiles[file], panel)
    : new URL(file === "pico-pins.js" ? "dist/" + file : "web/" + file, hub);
  if (!file.endsWith(".js") && !file.endsWith(".mjs")) {
    copyFileSync(input, destination);
    continue;
  }
  entries[file] = fileURLToPath(input);
}
for (const extension of [".js", ".mjs"]) {
  const entryPoints = Object.entries(entries)
    .filter(([file]) => file.endsWith(extension))
    .map(([file, input]) => ({ in: input, out: file.slice(0, -extension.length) }));
  await build({
    entryPoints,
    bundle: true,
    format: "esm",
    platform: "browser",
    outdir: fileURLToPath(output),
    outExtension: { ".js": extension },
    plugins: [externals],
  });
}

const production = new URL("dist/production/web/", hub);
cpSync(new URL("production-web/", hub), production, { recursive: true });
for (const file of [...vendor, ...generated.keys()]) {
  copyFileSync(new URL(file, output), new URL(file, production));
}
