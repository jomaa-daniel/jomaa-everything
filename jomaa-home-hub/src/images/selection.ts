import { Fields } from "../json.js";
import { FeaturePlan } from "./feature-plan.js";
import { isWifiTransport } from "../pico-pins.js";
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
  const plan = new FeaturePlan(catalog, f.value("features"));
  const features = plan.forFlash();
  const radio = f.value("wifi");
  if (plan.usesWifi !== (radio !== null)) throw new PicoError(400, "Supply Wi-Fi settings only for Wi-Fi images");
  const wifi = radio === null ? null : wifiSettings(radio);
  if (!f.has("wiring")) return { features, wifi };
  const wiring = validatedWiring(() => imageWiring(f.value("wiring"), wifi?.transport ?? null, features));
  return { features, wifi, wiring };
}

export function validatedWiring(read: () => PicoWiring) {
  try {
    return read();
  } catch (error) {
    throw new PicoError(400, error instanceof Error ? error.message : "Invalid wiring");
  }
}

export function wifiSettings(value: unknown): WifiSettings {
  const input = new Fields(value, "Wi-Fi").exact("ssid", "password", "transport");
  const ssid = input.string("ssid"),
    password = input.string("password"),
    transport = input.string("transport");
  const valid = (field: string, max: number) => Buffer.byteLength(field) <= max && !/[\r\n\0]/.test(field);
  if (!ssid || !valid(ssid, ssidMaxBytes) || !valid(password ?? "", passwordMaxBytes) || !isWifiTransport(transport))
    throw new PicoError(400, "Invalid Wi-Fi settings");
  return { ssid, password, transport };
}
