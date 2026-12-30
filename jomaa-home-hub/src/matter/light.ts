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
import { lightCommand, type LightCommand } from "./protocol.js";

/** Resolve all paths for a configured endpoint once. */
function endpoint({ endpoint, minKelvin, maxKelvin }: MatterDeviceConfig) {
  const path = (cluster: Cluster, attribute = 0) => `${endpoint}/${cluster}/${attribute}`;
  const power = path(Cluster.Power);
  const level = path(Cluster.Level);
  const hue = path(Cluster.Color, ColorAttribute.Hue);
  const white = path(Cluster.Color, ColorAttribute.Temperature);
  const minimum = path(Cluster.Color, ColorAttribute.MinTemperature);
  const maximum = path(Cluster.Color, ColorAttribute.MaxTemperature);

  function range({ attributes }: MatterNode): [number, number] {
    const cool = attributes[minimum];
    const warm = attributes[maximum];
    return typeof cool === "number" && typeof warm === "number" && cool > 0 && warm > cool
      ? [miredsToKelvin(warm), miredsToKelvin(cool)]
      : [minKelvin, maxKelvin];
  }
  return {
    range,
    supported({ attributes }: MatterNode): Features {
      return { brightness: level in attributes, color: hue in attributes, colorTemperature: white in attributes };
    },
    read(node: MatterNode): State {
      const on = node.attributes[power];
      if (typeof on !== "boolean")
        throw new MatterError(`matter node ${node.nodeId} has no OnOff on endpoint ${endpoint}`);
      const brightness = node.attributes[level];
      const mireds = node.attributes[white];
      return {
        on,
        brightness: typeof brightness === "number" ? levelToPct(brightness) : 0,
        colorTemperaturePct:
          typeof mireds === "number" && mireds > 0 ? pctFromKelvin(...range(node), miredsToKelvin(mireds)) : 0,
      };
    },
  };
}

export class MatterLight implements Device {
  readonly #endpoint;
  constructor(
    private readonly matter: MatterNodes,
    private readonly config: MatterDeviceConfig,
  ) {
    this.#endpoint = endpoint(config);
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
    const { nodeId, endpoint } = this.config;
    const send = (command: LightCommand) => this.matter.invoke(nodeId, endpoint, ...command, signal);
    const white = (percent: number) => {
      const kelvin = kelvinAtPct(...this.#endpoint.range(node), percent);
      return send(lightCommand.white(kelvinToMireds(kelvin)));
    };
    await applyLight(command, this.#endpoint.supported(node), signal, {
      power: (value) => send(lightCommand.power(value)),
      level: (value) => send(lightCommand.level(pctToLevel(value))),
      white,
      color: (value) => send(lightCommand.color(...rgbToHueSat(value))),
    });
  }
}
