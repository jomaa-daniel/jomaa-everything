import "./preinit.js";
import "@matter-server/custom-clusters";
import { ConfigStorage, Environment, Logger, LogLevel, MatterController } from "@matter-server/ws-controller";
import { NodeConnectionState, NodeId, ObserverGroup } from "@matter/main";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Fields, parseJson } from "../json.js";
import type { Log } from "../log.js";
import { domain } from "../domain-settings.js";
import { MatterInventory, MatterMonitor, uptimeAttribute, uptimeSeconds } from "./inventory.js";

const vendorId = 0xfff1;
const fabricId = 1;
const discoveryAttributes = "0/51/65531";
const uptimeId = 2;

export interface MatterOptions {
  storagePath: string;
  /** HCI id of the Bluetooth adapter for pairing new devices; null leaves Bluetooth off. */
  bluetoothAdapter: number | null;
  log: Log;
}

/** The library version, which the controller reports as its software version. */
function controllerVersion(): string {
  const manifest = new URL("../../package.json", import.meta.resolve("@matter-server/ws-controller"));
  const pkg = new Fields(parseJson(readFileSync(manifest, "utf8")), "Matter package");
  const version = pkg.string("version");
  if (!version) throw new Error("Missing Matter controller version");
  return version;
}

const logLevels = new Map([
  ["debug", LogLevel.DEBUG],
  ["info", LogLevel.INFO],
  ["warn", LogLevel.WARN],
  ["error", LogLevel.ERROR],
]);

/** The parts of a started controller. */
export interface Running {
  config: ConfigStorage;
  controller: MatterController;
  handler: MatterController["commandHandler"];
}

/** Owns open storage, the embedded server and its observers during startup and teardown. */
export class Fabric {
  readonly #env = Environment.default;
  #config: ConfigStorage | null = null;
  #controller: MatterController | null = null;
  #monitor: MatterMonitor | null = null;
  #observers = new ObserverGroup();
  readonly #opts: MatterOptions;
  readonly #inventory: MatterInventory;
  constructor(opts: MatterOptions) {
    this.#opts = opts;
    this.#inventory = new MatterInventory(join(opts.storagePath, domain.matter.inventoryFile));
    const level = process.env["MATTER_LOG_LEVEL"]?.toLowerCase() ?? "";
    Logger.level = logLevels.get(level) ?? LogLevel.NOTICE;
    const { vars } = this.#env;
    vars.set("runtime.signals", false);
    vars.set("storage.path", opts.storagePath);
    if (opts.bluetoothAdapter !== null) {
      vars.set("ble.enable", true);
      vars.set("ble.hci.id", opts.bluetoothAdapter);
    }
  }
  get inventory() {
    return this.#inventory;
  }
  recordContact(nodeId: number, uptime?: number | null) {
    try {
      this.inventory.seen(nodeId, uptime);
    } catch (err) {
      this.#opts.log.warn("matter contact recording failed", { nodeId, err });
    }
  }
  monitor({ handler }: Running) {
    const observe = () => {
      const targets = [];
      for (const id of handler.getNodeIds()) {
        const { available, attributes } = handler.getNodeDetails(id);
        const list = attributes[discoveryAttributes];
        const supportsUptime = uptimeAttribute in attributes || (Array.isArray(list) && list.includes(uptimeId));
        targets.push({ nodeId: Number(id), available, supportsUptime });
      }
      return targets;
    };
    this.#monitor = new MatterMonitor(
      {
        nodes: observe,
        hasNode: (id) => handler.hasNode(NodeId(BigInt(id))),
        read: (id, paths) => handler.handleReadAttributes(NodeId(BigInt(id)), paths, true),
      },
      this.inventory,
      this.#opts.log,
    );
    this.#monitor.start();
  }
  #observe({ events }: Running["handler"]) {
    const joined = (id: NodeId) => {
      this.recordContact(Number(id));
      this.#monitor?.refreshCapabilities(Number(id));
    };
    this.#observers.on(events.nodeAdded, joined);
    this.#observers.on(events.nodeStateChanged, (id, state) => {
      if (state === NodeConnectionState.Connected) joined(id);
    });
    this.#observers.on(events.attributeChanged, (id, { path, value }) => {
      if (value === undefined) return;
      const uptime = path.endpointId === 0 && path.clusterId === 51 && path.attributeId === uptimeId;
      this.recordContact(Number(id), uptime ? uptimeSeconds(value) : undefined);
    });
    this.#observers.on(events.eventChanged, (id, update) => {
      if (update.events.length !== 0) this.recordContact(Number(id));
    });
    this.#observers.on(events.nodeStructureChanged, (id) => this.#monitor?.refreshCapabilities(Number(id)));
    this.#observers.on(events.nodeDecommissioned, (id) => {
      const nodeId = Number(id);
      this.#monitor?.forget(nodeId);
      try {
        this.inventory.remove(nodeId);
      } catch (err) {
        this.#opts.log.warn("matter inventory removal failed", { nodeId, err });
      }
    });
  }

  async start(): Promise<Running> {
    const tempDir = join(this.#opts.storagePath, domain.matter.otaDirectory);
    const options = {
      serverVersion: controllerVersion(),
      bleProxyEnabled: false,
      disableThreadDiagnostics: true,
      otaUpload: { tempDir },
    };
    const config = await ConfigStorage.create(this.#env);
    this.#config = config;
    const controller = await MatterController.create(this.#env, config, options, { vendorId, fabricId });
    this.#controller = controller;
    const handler = controller.commandHandler;
    this.#observe(handler);
    await controller.otaUploads.cleanupOrphans();
    await handler.initializeNodes();
    return { config, controller, handler };
  }
  async teardown() {
    this.#monitor?.stop();
    this.#monitor = null;
    this.#observers.close();
    this.#observers = new ObserverGroup();
    const controller = this.#controller,
      config = this.#config;
    this.#controller = null;
    this.#config = null;
    const close = async (description: string, release: () => Promise<unknown>) => {
      try {
        await release();
      } catch (err) {
        this.#opts.log.warn(description, { err });
      }
    };
    if (controller) await close("stopping the matter controller failed", () => controller.stop());
    if (config) await close("closing matter config storage failed", () => config.close());
  }

  async close() {
    try {
      await this.teardown();
    } finally {
      this.#inventory.close();
      await this.#env.runtime.close();
    }
  }
}
