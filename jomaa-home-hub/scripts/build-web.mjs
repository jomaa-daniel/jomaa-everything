import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { picoHeader } from "../dist/pico-wiring.js";

cpSync(new URL("../web", import.meta.url), new URL("../dist/web", import.meta.url), {
  recursive: true,
  filter: (source) => !source.endsWith(".test.js"),
});

const prototypeLayout = JSON.parse(readFileSync(new URL("../prototype-board.json", import.meta.url), "utf8"));
writeFileSync(
  new URL("../dist/web/prototype-config.js", import.meta.url),
  `export const layout = ${JSON.stringify(prototypeLayout)};
export const header = ${JSON.stringify(picoHeader)};
`,
);

const panel = new URL("../../jomaa-static-pages/device-panel/", import.meta.url);
for (const [source, target] of [
  ["index.html", "lights.html"],
  ["app.js", "lights.js"],
  ["controller.mjs", "lights-controller.mjs"],
  ["hub-gateway.mjs", "lights-hub-gateway.mjs"],
  ["style.css", "lights.css"],
]) {
  cpSync(new URL(source, panel), new URL("../dist/web/" + target, import.meta.url));
}
const lightsConfig = JSON.parse(readFileSync(new URL("config.json", panel), "utf8"));
writeFileSync(
  new URL("../dist/web/lights-config.mjs", import.meta.url),
  `export default ${JSON.stringify(lightsConfig)};\n`,
);

const player = spawnSync(
  "python3",
  [fileURLToPath(new URL("../../jomaa-cameras/build.py", import.meta.url)), "--player"],
  { stdio: "inherit" },
);
if (player.status !== 0) process.exit(player.status ?? 1);
