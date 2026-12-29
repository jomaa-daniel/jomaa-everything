import { Cluster } from "./descriptors.js";
import { MatterError } from "./nodes.js";
import { errorMessage } from "../device.js";

/** Preserve cancellation and translate external failures for the HTTP layer. */
export function call<T>(operation: Promise<T>) {
  return operation.catch((reason: unknown) => {
    if (reason instanceof MatterError || reason instanceof DOMException) throw reason;
    throw new MatterError(errorMessage(reason), reason);
  });
}

enum Action {
  On = "on",
  Off = "off",
  Level = "moveToLevelWithOnOff",
  White = "moveToColorTemperature",
  Color = "moveToHueAndSaturation",
}
const transition = { transitionTime: 0, optionsMask: 0, optionsOverride: 0 };

/** Each Matter operation supplies its cluster, wire name and payload together. */
export const lightCommand = {
  power: (on: boolean) => [Cluster.Power, on ? Action.On : Action.Off, {}] as const,
  level: (level: number) => [Cluster.Level, Action.Level, { level, ...transition }] as const,
  white: (colorTemperatureMireds: number) =>
    [Cluster.Color, Action.White, { colorTemperatureMireds, ...transition }] as const,
  color: (hue: number, saturation: number) =>
    [Cluster.Color, Action.Color, { hue, saturation, ...transition }] as const,
};
export type LightCommand = ReturnType<(typeof lightCommand)[keyof typeof lightCommand]>;
export type Invocation = [...LightCommand, signal: AbortSignal];
