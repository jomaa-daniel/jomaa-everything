import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import { section, positive, text } from "../startup/schema.js";

export const imageConfigFile = new URL("jomaa-images/config.json", releaseRoot);

// A release shares one settings snapshot across USB, simulated and Wi-Fi boards.
const raw = parseJson(readFileSync(imageConfigFile, "utf8"));
export const image = new Fields(raw, "image");

export function imageCommand(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw new Error("Invalid image command");
  return value.map((arg) => text(arg, "image command"));
}

const readOptions = section(
  {
    command: imageCommand,
    runStateFile: text,
    maxRequestBytes: positive,
    maxOutputBytes: positive,
    historyLimit: positive,
    pollMilliseconds: positive,
    flashTimeoutSeconds: positive,
    inspectionTimeoutSeconds: positive,
    commandTimeoutSeconds: positive,
  },
  true,
);

export function imageSettings() {
  const options = readOptions(raw, "image");
  if (/^(?:\/|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/.test(options.runStateFile)) throw new Error("Invalid runStateFile");
  return options;
}

export const simulator = new Fields(image.value("simulation"), "simulation");
export const fan = new Fields(image.value("fan"), "fan");
