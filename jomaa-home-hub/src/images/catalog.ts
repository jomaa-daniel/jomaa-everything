import { Fields } from "../json.js";
import { isWifiTransport } from "../pico-pins.js";
import { PicoError, type Feature } from "./types.js";

function malformed(): never {
  throw new PicoError(503, "Invalid image catalog");
}

/** File-backed board metadata and the USB process report the same feature graph. */
export function imageCatalog(input: Fields) {
  const ids = new Set<string>();
  const dependencies = (names: readonly unknown[]) =>
    names.map((name) => (typeof name === "string" ? name : malformed()));
  const features = input.list("features").map((row): Feature => {
    const entry = new Fields(row, "image feature");
    const id = entry.string("id");
    if (!id || ids.has(id)) malformed();
    ids.add(id);
    return {
      id,
      label: entry.string("label") ?? id,
      description: entry.string("description") ?? "",
      default: entry.bool("default") ?? false,
      requires: dependencies(entry.list("requires")),
      ...(entry.has("requiresAny") ? { requiresAny: dependencies(entry.list("requiresAny")) } : {}),
    };
  });
  if (!features.length) malformed();
  for (const { requires, requiresAny = [] } of features)
    if ([...requires, ...requiresAny].some((id) => !ids.has(id))) malformed();
  const transport = input.string("defaultWifiTransport");
  if (!isWifiTransport(transport)) throw new PicoError(503, "Invalid radio default");
  return { features, defaultWifiTransport: transport };
}
