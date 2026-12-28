import "./preinit.js";
import "@matter-server/custom-clusters";
import { ConfigStorage, Environment, Logger, LogLevel, MatterController } from "@matter-server/ws-controller";
import { NodeConnectionState, NodeId, ObserverGroup } from "@matter/main";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Log } from "../log.js";
import { domain } from "../domain-settings.js";
import { MatterInventory, MatterMonitor, uptimeAttribute, uptimeSeconds } from "./inventory.js";

const vendorId = 0xfff1;
const fabricId = 1;

export interface MatterOptions {
  storagePath: string;
  /** HCI id of the Bluetooth adapter for pairing new devices; null leaves Bluetooth off. */
  bluetoothAdapter: number | null;
  log: Log;
}

/** The library version, which the controller reports as its software version. */
function controllerVersion(): string {
  const entry = fileURLToPath(import.meta.resolve("@matter-server/ws-controller"));
  const pkg = JSON.parse(readFileSync(join(dirname(entry), "../../package.json"), "utf8")) as { version: string };
  return pkg.version;
}

function matterLogLevel(name: string): LogLevel {
  switch (name.toLowerCase()) {
    case "debug":
      return LogLevel.DEBUG;
    case "info":
      return LogLevel.INFO;
    case "warn":
      return LogLevel.WARN;
    case "error":
      return LogLevel.ERROR;
    default:
      return LogLevel.NOTICE;
  }
}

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
  recordContact(nodeId: number, uptime?: number | null): void {
    try {
      this.#inventory.seen(nodeId, uptime);
    } catch (err) {
      this.#opts.log.warn("matter contact recording failed", { nodeId, err });
    }
  }

  constructor(opts: MatterOptions) {
    this.#opts = opts;
    this.#inventory = new MatterInventory(join(opts.storagePath, domain.matter.inventoryFile));
    Logger.level = matterLogLevel(process.env["MATTER_LOG_LEVEL"] ?? "");
    // The hub handles SIGINT and SIGTERM and stops the controller itself.
    this.#env.vars.set("runtime.signals", false);
    this.#env.vars.set("storage.path", opts.storagePath);
    if (opts.bluetoothAdapter !== null) {
      this.#env.vars.set("ble.enable", true);
      this.#env.vars.set("ble.hci.id", opts.bluetoothAdapter);
    }
  }

  get inventory() {
    return this.#inventory;
  }
  monitor(running: Running) {
    const log = this.#opts.log;
    this.#monitor = new MatterMonitor(
      {
        nodes: () =>
          running.handler.getNodeIds().map((id) => {
            const data = running.handler.getNodeDetails(id);
            const listed = data.attributes["0/51/65531"];
            return {
              nodeId: Number(id),
              available: data.available,
              supportsUptime: uptimeAttribute in data.attributes || (Array.isArray(listed) && listed.includes(2)),
            };
          }),
        hasNode: (nodeId) => running.handler.hasNode(NodeId(BigInt(nodeId))),
        read: (nodeId, paths) => running.handler.handleReadAttributes(NodeId(BigInt(nodeId)), paths, true),
      },
      this.#inventory,
      log,
    );
    this.#monitor.start();
  }
  async start(): Promise<Running> {
    const config = await ConfigStorage.create(this.#env);
    this.#config = config;
    const controller = await MatterController.create(
      this.#env,
      config,
      {
        serverVersion: controllerVersion(),
        bleProxyEnabled: false,
        // The hub doesn't show Thread network diagnostics; pairing over Thread doesn't need them.
        disableThreadDiagnostics: true,
        otaUpload: { tempDir: join(this.#opts.storagePath, domain.matter.otaDirectory) },
      },
      { vendorId, fabricId },
    );
    this.#controller = controller;
    const handler = controller.commandHandler;
    this.#observers.on(handler.events.nodeStateChanged, (id, state) => {
      if (state === NodeConnectionState.Connected) {
        this.recordContact(Number(id));
        this.#monitor?.refreshCapabilities(Number(id));
      }
    });
    this.#observers.on(handler.events.attributeChanged, (id, data) => {
      if (data.value === undefined) return;
      const { endpointId, clusterId, attributeId } = data.path;
      this.recordContact(
        Number(id),
        `${endpointId}/${clusterId}/${attributeId}` === uptimeAttribute ? uptimeSeconds(data.value) : undefined,
      );
    });
    this.#observers.on(handler.events.eventChanged, (id, data) => {
      if (data.events.length) this.recordContact(Number(id));
    });
    this.#observers.on(handler.events.nodeAdded, (id) => {
      this.recordContact(Number(id));
      this.#monitor?.refreshCapabilities(Number(id));
    });
    this.#observers.on(handler.events.nodeStructureChanged, (id) => this.#monitor?.refreshCapabilities(Number(id)));
    this.#observers.on(handler.events.nodeDecommissioned, (id) => {
      try {
        this.#inventory.remove(Number(id));
      } catch (err) {
        this.#opts.log.warn("matter inventory removal failed", { nodeId: Number(id), err });
      }
    });
    await controller.otaUploads.cleanupOrphans();
    // Starts the controller, loads each node's attributes and connects to them.
    await controller.commandHandler.initializeNodes();
    return { config, controller, handler: controller.commandHandler };
  }

  async teardown(): Promise<void> {
    this.#monitor?.stop();
    this.#monitor = null;
    this.#observers.close();
    this.#observers = new ObserverGroup();
    const log = this.#opts.log;
    try {
      await this.#controller?.stop();
    } catch (err) {
      log.warn("stopping the matter controller failed", { err });
    }
    try {
      await this.#config?.close();
    } catch (err) {
      log.warn("closing matter config storage failed", { err });
    }
    this.#controller = null;
    this.#config = null;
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
