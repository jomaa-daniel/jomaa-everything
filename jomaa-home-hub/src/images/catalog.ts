import { Fields } from "../json.js";
import { isWifiTransport } from "../pico-pins.js";
import { PicoError, type Feature } from "./types.js";

function malformed(): never {
  throw new PicoError(503, "Invalid image catalog");
}

/** File-backed board metadata and the USB process report the same feature graph. */
export function imageCatalog(input: Fields) {
  const catalog = new Map<string, Feature>();
  const references = new Set<string>();
  for (const row of input.list("features")) {
    const entry = new Fields(row, "image feature");
    const id = entry.string("id");
    if (!id || catalog.has(id)) malformed();
    const dependencies = (names: readonly unknown[]) =>
      names.map((name) => {
        if (typeof name !== "string") return malformed();
        references.add(name);
        return name;
      });
    const feature: Feature = {
      id,
      label: entry.string("label") ?? id,
      description: entry.string("description") ?? "",
      default: entry.bool("default") ?? false,
      requires: dependencies(entry.list("requires")),
    };
    if (entry.has("requiresAny")) feature.requiresAny = dependencies(entry.list("requiresAny"));
    catalog.set(id, feature);
  }
  if (!catalog.size) malformed();
  for (const name of references) if (!catalog.has(name)) malformed();
  const transport = input.string("defaultWifiTransport");
  if (!isWifiTransport(transport)) throw new PicoError(503, "Invalid radio default");
  return { features: [...catalog.values()], defaultWifiTransport: transport };
}
