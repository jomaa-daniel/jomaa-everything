import { transfer } from "./bounded-response.js";
import { domain } from "./domain-settings.js";
// Drives Govee lights through Govee's cloud API (https://developer.govee.com).
import { randomUUID } from "node:crypto";
import type { GoveeDeviceConfig } from "./config.js";
import {
  allFeatures,
  kelvinAtPct,
  pctFromKelvin,
  applicable,
  type Command,
  type Device,
  type Features,
  type State,
} from "./device.js";
import { Fields, JsonShapeError, parseJson } from "./json.js";

/** Govee's public API. */
export const defaultBaseURL = domain.govee.baseURL;

const capOnOff = "devices.capabilities.on_off";
const capRange = "devices.capabilities.range";
const capColor = "devices.capabilities.color_setting";
const requestTimeoutMs = domain.govee.timeoutMs;
const endpoint = { state: "/router/api/v1/device/state", control: "/router/api/v1/device/control" } as const;
const power = { type: capOnOff, instance: "powerSwitch" };
const dim = { type: capRange, instance: "brightness" };
const white = { type: capColor, instance: "colorTemperatureK" };
const rgb = { type: capColor, instance: "colorRgb" };

/** Which light a request is about. */
interface Target {
  sku: string;
  device: string;
}

interface Control extends Target {
  capability: { type: string; instance: string; value: number };
}

/** Holds the API key and base URL shared by every Govee light. */
export class GoveeClient {
  constructor(
    readonly apiKey: string,
    readonly baseURL: string,
  ) {}

  /** Posts a request and returns the response's payload. */
  async post(path: string, payload: Target | Control, signal: AbortSignal): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(this.baseURL + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Govee-API-Key": this.apiKey },
        body: JSON.stringify({ requestId: randomUUID(), payload }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
      });
    } catch (err) {
      throw new Error(`govee ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    const chunks: Uint8Array[] = [];
    await transfer(
      res,
      domain.govee.maxBytes,
      () => new Error("Govee response too large"),
      (chunk) => {
        chunks.push(chunk);
      },
    );
    const raw = Buffer.concat(chunks).toString("utf8");
    if (res.status !== 200) {
      throw new Error(`govee ${path}: HTTP ${res.status}: ${raw.trim()}`);
    }
    let out: Fields;
    let code: number | null;
    try {
      out = new Fields(parseJson(raw), "response");
      code = out.number("code");
    } catch (err) {
      if (err instanceof JsonShapeError) {
        throw new Error(`govee ${path}: bad response: ${err.message}`, { cause: err });
      }
      throw err;
    }
    // Govee reports some failures as HTTP 200 with a non-200 code in the body.
    if (code !== null && code !== 0 && code !== 200) {
      throw new Error(
        `govee ${path}: code ${code}: ${typeof out.value("msg") === "string" ? String(out.value("msg")) : ""}`,
      );
    }
    return out.value("payload");
  }
}

/** One Govee bulb or lamp. */
export class GoveeLight implements Device {
  readonly id: string;
  readonly name: string;
  readonly #client: GoveeClient;
  readonly #target: Target;
  readonly #minK: number;
  readonly #maxK: number;

  constructor(client: GoveeClient, cfg: GoveeDeviceConfig) {
    this.#client = client;
    this.id = cfg.id;
    this.name = cfg.name;
    this.#target = { sku: cfg.sku, device: cfg.device };
    this.#minK = cfg.minKelvin;
    this.#maxK = cfg.maxKelvin;
  }

  features(): Features {
    return allFeatures;
  }

  /** Reads the cloud's connection flag independently of the power setting. */
  async connection(signal: AbortSignal): Promise<boolean | null> {
    const payload = await this.#client.post(endpoint.state, this.#target, signal);
    return stateValues(payload).online;
  }

  async #control(capability: Omit<Control["capability"], "value">, value: number, signal: AbortSignal): Promise<void> {
    await this.#client.post(endpoint.control, { ...this.#target, capability: { ...capability, value } }, signal);
  }

  /**
   * Sends each changed field as its own Govee call, power first. Govee's API
   * takes one capability per request.
   */
  async apply(command: Command, signal: AbortSignal): Promise<void> {
    const cmd = applicable(command, this.features());
    if (cmd.on !== null) {
      await this.#control(power, cmd.on ? 1 : 0, signal);
    }
    if (cmd.brightness !== null) {
      await this.#control(dim, cmd.brightness, signal);
    }
    if (cmd.colorTemperaturePct !== null) {
      const k = kelvinAtPct(this.#minK, this.#maxK, cmd.colorTemperaturePct);
      await this.#control(white, k, signal);
    }
    if (cmd.color !== null) {
      await this.#control(rgb, cmd.color.toInt(), signal);
    }
  }

  /** Asks Govee for the light's current state. */
  async state(signal: AbortSignal): Promise<State> {
    const payload = await this.#client.post(endpoint.state, this.#target, signal);
    const { online, values } = stateValues(payload);
    if (online === false) throw new Error("Device is offline.");
    const powered = values.get(power.instance);
    if (powered === undefined) {
      throw new Error(`govee state for ${this.id}: no powerSwitch value`);
    }
    const brightness = values.get(dim.instance);
    if (brightness === undefined) {
      throw new Error(`govee state for ${this.id}: no brightness value`);
    }
    const k = values.get(white.instance) ?? 0;
    return {
      on: powered === 1,
      brightness: Math.trunc(brightness),
      colorTemperaturePct: k > 0 ? pctFromKelvin(this.#minK, this.#maxK, Math.trunc(k)) : 0,
    };
  }
}

/** Connection status and numeric capabilities from the same cloud observation. */
function stateValues(payload: unknown) {
  const values = new Map<string, number>();
  let online: boolean | null = null;
  if (payload === null) return { online, values };
  for (const raw of new Fields(payload, "payload").list("capabilities")) {
    const c = new Fields(raw, "capability");
    const instance = c.string("instance");
    const state = c.value("state");
    const value = state === null ? null : new Fields(state, "state").value("value");
    if (instance === "online") {
      if (value === true || value === 1) online = true;
      if (value === false || value === 0) online = false;
    } else if (instance !== null && typeof value === "number") {
      values.set(instance, value);
    }
  }
  return { online, values };
}
