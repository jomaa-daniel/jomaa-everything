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
  for (const feature of catalog) {
    if (!features.includes(feature.id)) continue;
    if (!feature.requires.every((id) => features.includes(id)))
      throw new PicoError(400, `Select required features for ${feature.label}`);
    if (feature.requiresAny?.length && !feature.requiresAny.some((id) => features.includes(id)))
      throw new PicoError(400, `Select an output for ${feature.label}`);
  }
  const ordered = catalog.filter((x) => features.includes(x.id)).map((x) => x.id);
  const supplied = f.value("wifi");
  if (features.includes(PicoFeature.Wifi) !== (supplied !== null))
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
  const wifi = new Fields(value, "Wi-Fi")
    .only("ssid", "password", "transport")
    .required("ssid", "password", "transport");
  const ssid = wifi.string("ssid");
  const password = wifi.string("password");
  const transport = wifi.string("transport");
  if (
    ssid === null ||
    (password === null && wifi.value("password") !== null) ||
    Buffer.byteLength(ssid) < 1 ||
    Buffer.byteLength(ssid) > ssidMaxBytes ||
    Buffer.byteLength(password ?? "") > passwordMaxBytes ||
    /[\r\n\0]/.test(ssid + (password ?? "")) ||
    !isWifiTransport(transport)
  )
    throw new PicoError(400, "Invalid Wi-Fi settings");
  return { ssid, password, transport };
}
