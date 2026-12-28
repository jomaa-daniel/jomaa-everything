import { pctToLevel, levelToPct, kelvinToMireds, miredsToKelvin, rgbToHueSat } from "./measurements.js";
export { rgbToHueSat };
import type { MatterDeviceConfig } from "../config.js";
import {
  kelvinAtPct,
  noFeatures,
  pctFromKelvin,
  applyLight,
  type Command,
  type Device,
  type Features,
  type State,
} from "../device.js";
import { MatterError, MatterNotReadyError, type MatterNode, type MatterNodes } from "./nodes.js";

import { Cluster, ColorAttribute } from "./descriptors.js";
enum Action {
  On = "on",
  Off = "off",
  Level = "moveToLevelWithOnOff",
  White = "moveToColorTemperature",
  Color = "moveToHueAndSaturation",
}
const transition = { transitionTime: 0, optionsMask: 0, optionsOverride: 0 };

class Endpoint {
  constructor(private readonly config: MatterDeviceConfig) {}
  #attribute(cluster: Cluster, attribute = 0) {
    return `${this.config.endpoint}/${cluster}/${attribute}`;
  }
  supported({ attributes }: MatterNode): Features {
    return {
      brightness: this.#attribute(Cluster.Level) in attributes,
      color: this.#attribute(Cluster.Color, ColorAttribute.Hue) in attributes,
      colorTemperature: this.#attribute(Cluster.Color, ColorAttribute.Temperature) in attributes,
    };
  }
  range({ attributes }: MatterNode): [number, number] {
    const cool = attributes[this.#attribute(Cluster.Color, ColorAttribute.MinTemperature)],
      warm = attributes[this.#attribute(Cluster.Color, ColorAttribute.MaxTemperature)];
    if (typeof cool !== "number" || typeof warm !== "number" || !(cool > 0 && warm > cool))
      return [this.config.minKelvin, this.config.maxKelvin];
    return [miredsToKelvin(warm), miredsToKelvin(cool)];
  }
  read(node: MatterNode): State {
    const on = node.attributes[this.#attribute(Cluster.Power)];
    if (typeof on !== "boolean")
      throw new MatterError(`matter node ${node.nodeId} has no OnOff on endpoint ${this.config.endpoint}`);
    const brightness = node.attributes[this.#attribute(Cluster.Level)],
      white = node.attributes[this.#attribute(Cluster.Color, ColorAttribute.Temperature)];
    return {
      on,
      brightness: typeof brightness === "number" ? levelToPct(brightness) : 0,
      colorTemperaturePct:
        typeof white === "number" && white > 0 ? pctFromKelvin(...this.range(node), miredsToKelvin(white)) : 0,
    };
  }
}

export class MatterLight implements Device {
  readonly #endpoint: Endpoint;
  constructor(
    private readonly matter: MatterNodes,
    private readonly config: MatterDeviceConfig,
  ) {
    this.#endpoint = new Endpoint(config);
  }
  get id() {
    return this.config.id;
  }
  get nodeId() {
    return this.config.nodeId;
  }
  get name() {
    return this.matter.node(this.nodeId)?.displayName ?? this.config.name;
  }
  #available() {
    const node = this.matter.node(this.nodeId);
    if (node?.available) return node;
    if (!node && !this.matter.ready) throw new MatterNotReadyError();
    throw new MatterError(`matter node ${this.nodeId} is ${node ? "unreachable" : "not commissioned"}`);
  }
  features() {
    const node = this.matter.node(this.nodeId);
    return node ? this.#endpoint.supported(node) : noFeatures;
  }
  state(): Promise<State> {
    return Promise.resolve().then(() => this.#endpoint.read(this.#available()));
  }
  async apply(command: Command, signal: AbortSignal) {
    const node = this.#available();
    const invoke = (cluster: Cluster, action: Action, body: Record<string, unknown>) =>
      this.matter.invoke(this.nodeId, this.config.endpoint, cluster, action, body, signal);
    await applyLight(command, this.#endpoint.supported(node), {
      power: (on) => invoke(Cluster.Power, on ? Action.On : Action.Off, {}),
      level: (brightness) => invoke(Cluster.Level, Action.Level, { level: pctToLevel(brightness), ...transition }),
      white: (percent) => {
        const kelvin = kelvinAtPct(...this.#endpoint.range(node), percent);
        return invoke(Cluster.Color, Action.White, { colorTemperatureMireds: kelvinToMireds(kelvin), ...transition });
      },
      color: (rgb) => {
        const [hue, saturation] = rgbToHueSat(rgb);
        return invoke(Cluster.Color, Action.Color, { hue, saturation, ...transition });
      },
    });
  }
}
