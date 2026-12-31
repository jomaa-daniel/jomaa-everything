import { CloudLight, MatterDevice } from "../layout/protocol.js";

/** The same driver IDs appear in configuration, target lists and the device inventory. */
export const Driver = { Govee: CloudLight.source, Matter: MatterDevice.source } as const;
export type Driver = (typeof Driver)[keyof typeof Driver];

export const roomKind = "room";
export const testKind = "test";
const lightKinds = new Set<string>([...Object.values(Driver), testKind]);
export function isLightKind(value: unknown): value is Driver | typeof testKind {
  return typeof value === "string" && lightKinds.has(value);
}
