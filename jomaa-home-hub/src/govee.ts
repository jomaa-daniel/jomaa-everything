import { transfer } from "./bounded-response.js";
import { domain } from "./domain-settings.js";
import { randomUUID } from "node:crypto";
import type { GoveeDeviceConfig } from "./config.js";
import {
  allFeatures,
  kelvinAtPct,
  pctFromKelvin,
  applyLight,
  errorMessage,
  type Command,
  type Device,
  type State,
} from "./device.js";
import { Fields, JsonShapeError, parseJson } from "./json.js";

export const defaultBaseURL = domain.govee.baseURL;
enum Endpoint {
  State = "/router/api/v1/device/state",
  Control = "/router/api/v1/device/control",
}
enum Instance {
  Power = "powerSwitch",
  Brightness = "brightness",
  White = "colorTemperatureK",
  Rgb = "colorRgb",
  Online = "online",
}
const kinds = {
  [Instance.Power]: "devices.capabilities.on_off",
  [Instance.Brightness]: "devices.capabilities.range",
  [Instance.White]: "devices.capabilities.color_setting",
  [Instance.Rgb]: "devices.capabilities.color_setting",
} as const;
type Target = Pick<GoveeDeviceConfig, "sku" | "device">;
type ControlInstance = keyof typeof kinds;
type Control = Target & {
  capability: { type: (typeof kinds)[ControlInstance]; instance: ControlInstance; value: number };
};

async function payloadOf(path: Endpoint, response: Response) {
  const chunks: Uint8Array[] = [];
  await transfer(
    response,
    domain.govee.maxBytes,
    () => new Error("Govee response too large"),
    (chunk) => {
      chunks.push(chunk);
    },
  );
  const content = Buffer.concat(chunks).toString("utf8");
  const prefix = "govee " + path + ": ";
  if (response.status !== 200) throw new Error(prefix + "HTTP " + String(response.status) + ": " + content.trim());
  try {
    const reply = new Fields(parseJson(content), "response");
    const code = reply.number("code");
    if (code !== null && code !== 200 && code !== 0) {
      const reason = reply.value("msg");
      throw new Error(prefix + "code " + String(code) + ": " + (typeof reason === "string" ? reason : ""));
    }
    return reply.value("payload");
  } catch (error) {
    if (!(error instanceof JsonShapeError)) throw error;
    throw new Error(prefix + "bad response: " + error.message, { cause: error });
  }
}

export class GoveeClient {
  constructor(
    readonly apiKey: string,
    readonly baseURL: string,
  ) {}
  async post(path: Endpoint, payload: Target | Control, signal: AbortSignal) {
    const deadline = AbortSignal.timeout(domain.govee.timeoutMs);
    const request = {
      method: "POST",
      body: JSON.stringify({ requestId: randomUUID(), payload }),
      headers: { "Govee-API-Key": this.apiKey, "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, deadline]),
    };
    let response: Response;
    try {
      response = await fetch(this.baseURL + path, request);
    } catch (cause) {
      throw new Error("govee " + path + ": " + errorMessage(cause), { cause });
    }
    return payloadOf(path, response);
  }
}

/** The cloud can report cached power while the light itself is offline. */
function observation(payload: unknown) {
  const fields = payload === null ? [] : new Fields(payload, "payload").list("capabilities");
  let online: boolean | null = null;
  const readings = new Map<Instance, number>();
  for (const field of fields) {
    const item = new Fields(field, "capability");
    const name = item.string("instance");
    const state = item.value("state");
    if (state === null) continue;
    const value = new Fields(state, "state").value("value");
    const instance = Object.values(Instance).find((key) => key === name);
    if (instance === Instance.Online) {
      if (typeof value === "boolean" || value === 0 || value === 1) online = Boolean(value);
    } else if (instance && typeof value === "number") readings.set(instance, value);
  }
  return { online, readings };
}

export class GoveeLight implements Device {
  constructor(
    private readonly client: GoveeClient,
    private readonly config: GoveeDeviceConfig,
  ) {}
  get id() {
    return this.config.id;
  }
  get name() {
    return this.config.name;
  }
  get #target(): Target {
    const { device, sku } = this.config;
    return { device, sku };
  }
  features() {
    return allFeatures;
  }
  async #observe(signal: AbortSignal) {
    const raw = await this.client.post(Endpoint.State, this.#target, signal);
    return observation(raw);
  }
  async connection(signal: AbortSignal) {
    return (await this.#observe(signal)).online;
  }
  async state(signal: AbortSignal): Promise<State> {
    const { online, readings } = await this.#observe(signal);
    if (online === false) throw new Error("Device is offline.");
    const required = (key: Instance) => {
      const value = readings.get(key);
      if (value === undefined) throw new Error(`govee state for ${this.id}: no ${key} value`);
      return value;
    };
    const power = required(Instance.Power);
    const brightness = required(Instance.Brightness);
    if (power !== 0 && power !== 1) throw new Error("Invalid Govee power state");
    if (brightness < 0 || brightness > 100) throw new Error("Invalid Govee brightness");
    const kelvin = Math.trunc(readings.get(Instance.White) ?? 0);
    const { minKelvin, maxKelvin } = this.config;
    return {
      on: Boolean(power),
      brightness: Math.trunc(brightness),
      colorTemperaturePct: kelvin > 0 ? pctFromKelvin(minKelvin, maxKelvin, kelvin) : 0,
    };
  }
  async #control(signal: AbortSignal, instance: ControlInstance, value: number) {
    const capability: Control["capability"] = { type: kinds[instance], instance, value };
    await this.client.post(Endpoint.Control, { ...this.#target, capability }, signal);
  }
  apply(command: Command, signal: AbortSignal) {
    const { minKelvin, maxKelvin } = this.config;
    return applyLight(command, this.features(), signal, {
      power: (on) => this.#control(signal, Instance.Power, Number(on)),
      level: (brightness) => this.#control(signal, Instance.Brightness, brightness),
      white: (percent) => this.#control(signal, Instance.White, kelvinAtPct(minKelvin, maxKelvin, percent)),
      color: (rgb) => this.#control(signal, Instance.Rgb, rgb.toInt()),
    });
  }
}
