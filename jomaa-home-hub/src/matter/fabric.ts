import "./preinit.js";
import "@matter-server/custom-clusters";
import { ConfigStorage, Environment, Logger, LogLevel, MatterController } from "@matter-server/ws-controller";
import { NodeConnectionState, NodeId, ObserverGroup } from "@matter/main";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Fields, parseJson } from "../json.js";
import { Lifetime } from "../startup/lifetime.js";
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
  #lifetime = new Lifetime();
  #monitor: MatterMonitor | null = null;
  #observers = new ObserverGroup();
  readonly inventory: MatterInventory;
  constructor(private readonly opts: MatterOptions) {
    this.inventory = new MatterInventory(join(opts.storagePath, domain.matter.inventoryFile));
    const configured = process.env["MATTER_LOG_LEVEL"];
    Logger.level = logLevels.get(configured?.toLowerCase() ?? "") ?? LogLevel.NOTICE;
    const { vars } = this.#env;
    vars.set("runtime.signals", false);
    vars.set("storage.path", opts.storagePath);
    if (opts.bluetoothAdapter !== null) {
      vars.set("ble.enable", true);
      vars.set("ble.hci.id", opts.bluetoothAdapter);
    }
  }
  recordContact(nodeId: number, uptime?: number | null) {
    try {
      this.inventory.seen(nodeId, uptime);
    } catch (err) {
      this.opts.log.warn("matter contact recording failed", { nodeId, err });
    }
  }
  monitor({ handler }: Running) {
    const key = (id: number) => NodeId(BigInt(id));
    const describe = (id: NodeId) => {
      const { available, attributes } = handler.getNodeDetails(id);
      const supported = attributes[discoveryAttributes];
      const supportsUptime =
        uptimeAttribute in attributes || (Array.isArray(supported) && supported.includes(uptimeId));
      return { nodeId: Number(id), available, supportsUptime };
    };
    this.#monitor = new MatterMonitor(
      {
        nodes: () => Array.from(handler.getNodeIds(), describe),
        hasNode: (id) => handler.hasNode(key(id)),
        read: (id, paths) => handler.handleReadAttributes(key(id), paths, true),
      },
      this.inventory,
      this.opts.log,
    );
    this.#monitor.start();
  }
  #observe({ events }: Running["handler"]) {
    const observers = this.#observers;
    const refresh = (id: NodeId) => this.#monitor?.refreshCapabilities(Number(id));
    const joined = (id: NodeId) => {
      this.recordContact(Number(id));
      refresh(id);
    };
    observers.on(events.nodeAdded, joined);
    observers.on(events.nodeStateChanged, (id, state) => {
      if (state === NodeConnectionState.Connected) joined(id);
    });
    observers.on(events.attributeChanged, (id, { path, value }) => {
      if (value === undefined) return;
      const { endpointId, clusterId, attributeId } = path;
      const measured = endpointId === 0 && clusterId === 51 && attributeId === uptimeId;
      this.recordContact(Number(id), measured ? uptimeSeconds(value) : undefined);
    });
    observers.on(events.eventChanged, (id, update) => {
      if (update.events.length) this.recordContact(Number(id));
    });
    observers.on(events.nodeStructureChanged, refresh);
    observers.on(events.nodeDecommissioned, (id) => {
      this.#forget(Number(id));
    });
  }
  #forget(nodeId: number) {
    this.#monitor?.forget(nodeId);
    try {
      this.inventory.remove(nodeId);
    } catch (err) {
      this.opts.log.warn("matter inventory removal failed", { nodeId, err });
    }
  }
  async start(): Promise<Running> {
    const options = {
      serverVersion: controllerVersion(),
      bleProxyEnabled: false,
      disableThreadDiagnostics: true,
      otaUpload: { tempDir: join(this.opts.storagePath, domain.matter.otaDirectory) },
    };
    const config = await ConfigStorage.create(this.#env);
    this.#release("closing matter config storage failed", () => config.close());
    const controller = await MatterController.create(this.#env, config, options, { vendorId, fabricId });
    this.#release("stopping the matter controller failed", () => controller.stop());
    const handler = controller.commandHandler;
    this.#observe(handler);
    await controller.otaUploads.cleanupOrphans();
    await handler.initializeNodes();
    return { config, controller, handler };
  }
  #release(message: string, close: () => Promise<unknown>) {
    this.#lifetime.defer(async () => {
      try {
        await close();
      } catch (err) {
        this.opts.log.warn(message, { err });
      }
    });
  }
  async teardown() {
    this.#monitor?.stop();
    this.#monitor = null;
    this.#observers.close();
    this.#observers = new ObserverGroup();
    await this.#lifetime.stop();
    this.#lifetime = new Lifetime();
  }

  async close() {
    try {
      await this.teardown();
    } finally {
      this.inventory.close();
      await this.#env.runtime.close();
    }
  }
}
