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

/** Decodes and validates a layout, filling in defaults. */
export function parseConfig(raw: string): Config {
  try {
    const top = new Fields(parseJson(raw), "config");
    const layout = new Layout();
    const devices = top.list("devices").map((item, index) => layout.include(parseDevice(item, index)));
    const rooms = top.list("rooms").map((item, index) => layout.room(parseRoom(item, index)));
    return { listen: top.string("listen") ?? domain.listen, devices, rooms };
  } catch (err) {
    if (err instanceof JsonShapeError) {
      throw new Error(`config: ${err.message}`, { cause: err });
    }
    throw err;
  }
}

function parseDevice(raw: unknown, i: number): DeviceConfig {
  const d = new Fields(raw, `device ${i + 1}`);
  const id = d.string("id") ?? "";
  const f = new Fields(raw, `device ${JSON.stringify(id)}`);
  const name = f.string("name") ?? "";
  const driver = f.string("driver") ?? "";
  switch (driver) {
    case Driver.Govee: {
      const sku = f.string("sku") ?? "";
      const device = f.string("device") ?? "";
      const minKelvin = f.int("minKelvin") ?? 0;
      const maxKelvin = f.int("maxKelvin") ?? 0;
      if (sku === "" || device === "") {
        throw new JsonShapeError(`govee device ${JSON.stringify(id)} needs sku and device`);
      }
      if (minKelvin <= 0 || maxKelvin <= minKelvin) {
        throw new JsonShapeError(`govee device ${JSON.stringify(id)} needs minKelvin < maxKelvin`);
      }
      return { driver, id, name, sku, device, minKelvin, maxKelvin };
    }
    case Driver.Matter: {
      const nodeId = f.int("nodeId") ?? 0;
      if (nodeId <= 0) {
        throw new JsonShapeError(`matter device ${JSON.stringify(id)} needs nodeId`);
      }
      const endpoint = f.int("endpoint") || domain.matter.endpoint;
      const minKelvin = f.int("minKelvin") || domain.matter.minKelvin;
      const maxKelvin = f.int("maxKelvin") || domain.matter.maxKelvin;
      if (endpoint < 1) throw new JsonShapeError("Invalid Matter endpoint");
      if (minKelvin <= 0 || maxKelvin <= minKelvin) throw new JsonShapeError("Invalid Matter white range");
      return { driver, id, name, nodeId, endpoint, minKelvin, maxKelvin };
    }
    default:
      throw new JsonShapeError(`device ${JSON.stringify(id)} has unknown driver ${JSON.stringify(driver)}`);
  }
}

function parseRoom(raw: unknown, i: number): RoomConfig {
  const r = new Fields(raw, `room ${i + 1}`);
  const id = r.string("id") ?? "";
  const members: string[] = [];
  for (const item of r.list("members")) {
    if (typeof item !== "string") throw new JsonShapeError(`room ${JSON.stringify(id)} members must be strings`);
    members.push(item);
  }
  return { id, name: r.string("name") ?? "", members };
}

/** Resolve room membership against the devices and rooms already decoded. */
class Layout {
  readonly #targets = new Set<string>();
  include<T extends DeviceConfig | RoomConfig>(entry: T): T {
    const identifier = JSON.stringify(entry.id);
    if (!validID.test(entry.id))
      throw new JsonShapeError(`id ${identifier} must be lowercase letters, digits and dashes`);
    if (this.#targets.has(entry.id)) throw new JsonShapeError(`id ${identifier} is used twice`);
    this.#targets.add(entry.id);
    return entry;
  }
  room(entry: RoomConfig) {
    const missing = entry.members.find((id) => !this.#targets.has(id));
    if (missing !== undefined)
      throw new JsonShapeError(
        `room ${JSON.stringify(entry.id)} lists ${JSON.stringify(missing)}, which isn't a device or an earlier room`,
      );
    return this.include(entry);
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
  const separator = listen.lastIndexOf(":");
  const address = listen.slice(0, separator);
  const port = listen.slice(separator + 1);
  const bracketed = address.startsWith("[") && address.endsWith("]") && address.length > 2;
  if (separator < 0 || (!bracketed && address.includes(":")) || !/^\d+$/.test(port) || Number(port) > 65535)
    throw new Error(`config: listen ${JSON.stringify(listen)} must look like host:port or :port`);
  return { host: bracketed ? address.slice(1, -1) : address || null, port: Number(port) };
}
