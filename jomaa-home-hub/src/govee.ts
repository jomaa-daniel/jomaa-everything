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
  const bytes: Uint8Array[] = [];
  await transfer(
    response,
    domain.govee.maxBytes,
    () => new Error("Govee response too large"),
    (chunk) => {
      bytes.push(chunk);
    },
  );
  const body = Buffer.concat(bytes).toString("utf8");
  const prefix = `govee ${path}: `;
  if (response.status !== 200) throw new Error(prefix + `HTTP ${response.status}: ${body.trim()}`);
  try {
    const envelope = new Fields(parseJson(body), "response");
    const status = envelope.number("code");
    if (status === null || status === 200 || status === 0) return envelope.value("payload");
    const details = envelope.value("msg");
    throw new Error(prefix + `code ${status}: ${typeof details === "string" ? details : ""}`);
  } catch (cause) {
    if (cause instanceof JsonShapeError) throw new Error(prefix + "bad response: " + cause.message, { cause });
    throw cause;
  }
}

export class GoveeClient {
  constructor(
    readonly apiKey: string,
    readonly baseURL: string,
  ) {}
  async post(path: Endpoint, payload: Target | Control, signal: AbortSignal) {
    const expires = AbortSignal.timeout(domain.govee.timeoutMs);
    const body = JSON.stringify({ requestId: randomUUID(), payload });
    const headers = { "Govee-API-Key": this.apiKey, "Content-Type": "application/json" };
    const response = await fetch(this.baseURL + path, {
      headers,
      body,
      method: "POST",
      signal: AbortSignal.any([signal, expires]),
    }).catch((cause: unknown) => {
      throw new Error(`govee ${path}: ${errorMessage(cause)}`, { cause });
    });
    return payloadOf(path, response);
  }
}

/** The cloud can report cached power while the light itself is offline. */
class Observation {
  online: boolean | null = null;
  readonly #values = new Map<Instance, number>();
  constructor(payload: unknown) {
    if (payload === null) return;
    const capabilities = new Fields(payload, "payload").list("capabilities");
    for (const item of capabilities) {
      const field = new Fields(item, "capability");
      const name = field.string("instance");
      const state = field.value("state");
      if (state === null) continue;
      const value = new Fields(state, "state").value("value");
      if (name === Instance.Online) {
        if (value === 1 || value === true) this.online = true;
        if (value === 0 || value === false) this.online = false;
      } else if (typeof value === "number") {
        const key = Object.values(Instance).find((id) => id === name);
        if (key) this.#values.set(key, value);
      }
    }
  }
  read(config: GoveeDeviceConfig): State {
    if (this.online === false) throw new Error("Device is offline.");
    const requireValue = (key: Instance) => {
      const value = this.#values.get(key);
      if (value === undefined) throw new Error(`govee state for ${config.id}: no ${key} value`);
      return value;
    };
    const power = requireValue(Instance.Power);
    const brightness = requireValue(Instance.Brightness);
    if (power !== 0 && power !== 1) throw new Error("Invalid Govee power state");
    if (brightness < 0 || brightness > 100) throw new Error("Invalid Govee brightness");
    const kelvin = this.#values.get(Instance.White) ?? 0;
    return {
      on: power === 1,
      brightness: Math.trunc(brightness),
      colorTemperaturePct: kelvin > 0 ? pctFromKelvin(config.minKelvin, config.maxKelvin, Math.trunc(kelvin)) : 0,
    };
  }
}

export class GoveeLight implements Device {
  readonly #target: Target;
  constructor(
    private readonly client: GoveeClient,
    private readonly config: GoveeDeviceConfig,
  ) {
    const { sku, device } = config;
    this.#target = { sku, device };
  }
  get id() {
    return this.config.id;
  }
  get name() {
    return this.config.name;
  }
  features() {
    return allFeatures;
  }
  async #observe(signal: AbortSignal) {
    return new Observation(await this.client.post(Endpoint.State, this.#target, signal));
  }
  async connection(signal: AbortSignal) {
    return (await this.#observe(signal)).online;
  }
  async state(signal: AbortSignal) {
    return (await this.#observe(signal)).read(this.config);
  }
  apply(command: Command, signal: AbortSignal) {
    const send = async (instance: ControlInstance, value: number) => {
      const capability: Control["capability"] = { type: kinds[instance], instance, value };
      await this.client.post(Endpoint.Control, { ...this.#target, capability }, signal);
    };
    return applyLight(command, this.features(), signal, {
      power: (on) => send(Instance.Power, Number(on)),
      level: (value) => send(Instance.Brightness, value),
      white: (percent) => send(Instance.White, kelvinAtPct(this.config.minKelvin, this.config.maxKelvin, percent)),
      color: (value) => send(Instance.Rgb, value.toInt()),
    });
  }
}
