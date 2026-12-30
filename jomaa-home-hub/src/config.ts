import { Driver } from "./lights/protocol.js";
import { domain } from "./domain-settings.js";
import { readFileSync } from "node:fs";
import { Fields, JsonShapeError, parseJson } from "./json.js";

/** The whole layout file, with defaults filled in. */
export interface Config {
  listen: string;
  devices: DeviceConfig[];
  rooms: RoomConfig[];
}

/** One light. driver picks which fields apply. */
export type DeviceConfig = GoveeDeviceConfig | MatterDeviceConfig;

export interface GoveeDeviceConfig {
  driver: typeof Driver.Govee;
  id: string;
  name: string;
  sku: string;
  /** The colon-separated device id Govee assigns. */
  device: string;
  minKelvin: number;
  maxKelvin: number;
}

export interface MatterDeviceConfig {
  driver: typeof Driver.Matter;
  id: string;
  name: string;
  nodeId: number;
  /** Defaults to the Matter endpoint setting. */
  endpoint: number;
  /** The white range to assume when the device doesn't report one. */
  minKelvin: number;
  maxKelvin: number;
}

/**
 * Groups devices. Members may name devices or rooms listed earlier in the
 * file, so a "downstairs" room can contain "living-room" and "kitchen".
 */
export interface RoomConfig {
  id: string;
  name: string;
  members: string[];
}

const validID = /^[a-z0-9][a-z0-9-]*$/;

/** Reads and validates the layout file. */
export function loadConfig(path: string): Config {
  return parseConfig(readFileSync(path, "utf8"));
}

function decodeDevice(raw: unknown, index: number): DeviceConfig {
  const id = new Fields(raw, `device ${index + 1}`).string("id") ?? "";
  const label = "device " + JSON.stringify(id);
  const fields = new Fields(raw, label);
  const name = fields.string("name") ?? "";
  const driver = fields.string("driver") ?? "";
  if (driver === Driver.Matter) {
    const nodeId = fields.int("nodeId") ?? 0;
    if (nodeId < 1) throw new JsonShapeError("matter " + label + " needs nodeId");
    const endpoint = fields.int("endpoint") || domain.matter.endpoint;
    const minKelvin = fields.int("minKelvin") || domain.matter.minKelvin;
    const maxKelvin = fields.int("maxKelvin") || domain.matter.maxKelvin;
    if (endpoint < 1) throw new JsonShapeError("Invalid Matter endpoint");
    if (minKelvin <= 0 || minKelvin >= maxKelvin) throw new JsonShapeError("Invalid Matter white range");
    return { driver, id, name, nodeId, endpoint, minKelvin, maxKelvin };
  }
  if (driver !== Driver.Govee) throw new JsonShapeError(label + " has unknown driver " + JSON.stringify(driver));
  const sku = fields.string("sku"),
    device = fields.string("device");
  const minKelvin = fields.int("minKelvin") ?? 0,
    maxKelvin = fields.int("maxKelvin") ?? 0;
  if (!sku || !device) throw new JsonShapeError("govee " + label + " needs sku and device");
  if (minKelvin <= 0 || minKelvin >= maxKelvin)
    throw new JsonShapeError("govee " + label + " needs minKelvin < maxKelvin");
  return { driver, id, name, sku, device, minKelvin, maxKelvin };
}

export function parseConfig(raw: string): Config {
  const known = new Set<string>();
  function register(id: string) {
    const label = "id " + JSON.stringify(id);
    if (!validID.test(id)) throw new JsonShapeError(label + " must be lowercase letters, digits and dashes");
    if (known.has(id)) throw new JsonShapeError(label + " is used twice");
    known.add(id);
  }
  try {
    const root = new Fields(parseJson(raw), "config");
    const devices = root.list("devices").map((item, index) => {
      const device = decodeDevice(item, index);
      register(device.id);
      return device;
    });
    const rooms = root.list("rooms").map((item, index) => {
      const fields = new Fields(item, `room ${index + 1}`);
      const id = fields.string("id") ?? "";
      const label = "room " + JSON.stringify(id);
      const members = fields.list("members").map((value) => {
        if (typeof value !== "string") throw new JsonShapeError(label + " members must be strings");
        return value;
      });
      const name = fields.string("name") ?? "";
      for (const member of members) {
        if (!known.has(member))
          throw new JsonShapeError(`${label} lists ${JSON.stringify(member)}, which isn't a device or an earlier room`);
      }
      register(id);
      return { id, name, members };
    });
    return { listen: root.string("listen") ?? domain.listen, devices, rooms };
  } catch (error) {
    if (!(error instanceof JsonShapeError)) throw error;
    throw new Error("config: " + error.message, { cause: error });
  }
}

/** Whether any device needs the given driver. */
export function usesDriver(c: Config, driver: Driver): boolean {
  return c.devices.some((d) => d.driver === driver);
}

/** A listen address; a null host means every interface. */
export interface ListenAddress {
  host: string | null;
  port: number;
}

/** Splits a listen address like ":8080", "127.0.0.1:8080" or "[::1]:8080". */
export function parseListen(listen: string): ListenAddress {
  const parts = /^(?:\[([\s\S]+)\]|([^:]*)):(\d+)$/.exec(listen);
  if (!parts || Number(parts[3]) > 65535)
    throw new Error(`config: listen ${JSON.stringify(listen)} must look like host:port or :port`);
  return { host: parts[1] || parts[2] || null, port: Number(parts[3]) };
}
