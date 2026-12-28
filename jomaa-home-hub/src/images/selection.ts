import { Fields } from "../json.js";
import { isWifiTransport, PicoFeature, validFeatures } from "../pico-pins.js";
import { imageWiring, type PicoWiring } from "../pico-wiring.js";
import {
  PicoError,
  passwordMaxBytes,
  ssidMaxBytes,
  type Feature,
  type FlashRequest,
  type WifiSettings,
} from "./types.js";
export function flashRequest(value: unknown, catalog: Feature[]): FlashRequest {
  const f = new Fields(value, "image request").only("features", "wifi", "wiring").required("features", "wifi");
  const features = f.list("features");
  if (!features.length || !validFeatures(features, catalog))
    throw new PicoError(400, "Select supported features without duplicates");
  const selected = new Set(features);
  const ordered: string[] = [];
  for (const { id, label, requires, requiresAny } of catalog) {
    if (!selected.has(id)) continue;
    const supports = (dependency: string) => selected.has(dependency);
    if (!requires.every(supports)) throw new PicoError(400, `Select required features for ${label}`);
    if (requiresAny?.length && !requiresAny.some(supports)) throw new PicoError(400, `Select an output for ${label}`);
    ordered.push(id);
  }
  const supplied = f.value("wifi");
  if (selected.has(PicoFeature.Wifi) !== (supplied !== null))
    throw new PicoError(400, "Supply Wi-Fi settings only for Wi-Fi images");
  const wifi = supplied === null ? null : wifiSettings(supplied);
  if (!f.has("wiring")) return { features: ordered, wifi };
  let wiring: PicoWiring;
  try {
    wiring = imageWiring(f.value("wiring"), wifi?.transport ?? null, ordered);
  } catch (error) {
    throw new PicoError(400, error instanceof Error ? error.message : "Invalid wiring");
  }
  return { features: ordered, wifi, wiring };
}

export function wifiSettings(value: unknown): WifiSettings {
  const keys = ["ssid", "password", "transport"];
  const input = new Fields(value, "Wi-Fi").only(...keys).required(...keys);
  const ssid = input.string("ssid"),
    password = input.string("password"),
    transport = input.string("transport");
  const valid = (field: string, max: number) => Buffer.byteLength(field) <= max && !/[\r\n\0]/.test(field);
  if (!ssid || !valid(ssid, ssidMaxBytes) || !valid(password ?? "", passwordMaxBytes) || !isWifiTransport(transport))
    throw new PicoError(400, "Invalid Wi-Fi settings");
  return { ssid, password, transport };
}
