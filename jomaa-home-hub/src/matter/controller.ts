import "./preinit.js";
import { setTimeout as pause } from "node:timers/promises";
import { Fabric, type MatterOptions, type Running } from "./fabric.js";
import { NodeId } from "@matter/main";
import { DeviceClassification, Matter as MatterModel } from "@matter/main/model";
import { ClusterId, EndpointNumber } from "@matter/main/types";
import { domain } from "../domain-settings.js";
import { call } from "./protocol.js";
import { Pairing } from "./pairing.js";
import {
  abortable,
  MatterError,
  MatterNotReadyError,
  summarize,
  type MatterAdmin,
  type MatterNode,
  type MatterNodes,
  type NodeSummary,
} from "./nodes.js";
export { selectedCommissioningRequest } from "./pairing.js";
export type { MatterOptions } from "./fabric.js";

function deviceTypeName(id: number): string | null {
  const entry = MatterModel.deviceTypes.find((type) => type.id === id);
  if (!entry) return `Device type 0x${id.toString(16)}`;
  if (DeviceClassification.isUtility(entry.classification)) return null;
  return entry.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

/** One start loop owns retries. Shutdown waits for any partial start to settle. */
export class Matter implements MatterNodes, MatterAdmin {
  readonly #stopping = new AbortController();
  readonly #fabric: Fabric;
  readonly #pairing: Pairing;
  #running: Running | null = null;
  #opening: Promise<void> | undefined;
  #closing: Promise<void> | undefined;

  constructor(private readonly opts: MatterOptions) {
    this.#fabric = new Fabric(opts);
    this.#pairing = new Pairing(() => this.#require(), opts.log);
  }
  get ready() {
    return this.#running !== null;
  }
  run() {
    return (this.#opening ??= this.#open());
  }
  async #open() {
    const { signal } = this.#stopping;
    const { log } = this.opts;
    let delay = domain.matter.initialRetryMs;
    const stopping = () => signal.aborted;
    while (!stopping()) {
      try {
        const running = await this.#fabric.start();
        if (stopping()) return;
        this.#fabric.monitor(running);
        this.#running = running;
        log.info("matter controller started", {
          storage: this.opts.storagePath,
          nodes: running.handler.getNodeIds().length,
        });
        return;
      } catch (err) {
        if (stopping()) return;
        this.#running = null;
        log.error("matter controller failed to start", { err, retry_in: `${delay / 1000}s` });
        await this.#fabric.teardown();
        if (stopping()) return;
        await pause(delay, undefined, { signal }).catch((reason: unknown) => {
          if (!signal.aborted) throw reason;
        });
        delay = Math.min(delay * 2, domain.matter.maxRetryMs);
      }
    }
  }
  stop() {
    this.#stopping.abort();
    this.#running = null;
    return (this.#closing ??= this.#close());
  }
  async #close() {
    try {
      await this.#opening;
    } finally {
      await this.#fabric.close();
    }
  }
  /** The running controller's parts; throws until it has started. */
  #require(): Running {
    if (this.#running) return this.#running;
    throw new MatterNotReadyError();
  }

  node(nodeId: number): MatterNode | null {
    const handler = this.#running?.handler;
    if (!handler) return null;
    const key = NodeId(BigInt(nodeId));
    if (!handler.hasNode(key)) return null;
    const { available, is_bridge: isBridge, attributes } = handler.getNodeDetails(key);
    return { ...this.#fabric.inventory.get(nodeId), nodeId, available, isBridge, attributes };
  }
  nodes(): NodeSummary[] {
    const nodes: NodeSummary[] = [];
    for (const id of this.#require().handler.getNodeIds()) {
      const item = this.node(Number(id));
      if (item) nodes.push(summarize(item, deviceTypeName));
    }
    return nodes.sort((first, second) => first.nodeId - second.nodeId);
  }

  rename(nodeId: number, name: string) {
    return Promise.resolve().then(() => {
      this.#require();
      const current = this.node(nodeId);
      if (!current) throw new MatterError("Matter node is not paired with this hub");
      this.#fabric.inventory.rename(nodeId, name);
      return summarize({ ...current, ...this.#fabric.inventory.get(nodeId) }, deviceTypeName);
    });
  }

  /** Invokes a cluster command on one endpoint of a node. */
  async invoke(
    nodeId: number,
    endpoint: number,
    cluster: number,
    command: string,
    payload: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const { handler } = this.#require();
    const request = {
      nodeId: NodeId(BigInt(nodeId)),
      endpointId: EndpointNumber(endpoint),
      clusterId: ClusterId(cluster),
      commandName: command,
      data: payload,
    };
    await call(abortable(handler.handleInvoke(request), signal));
    this.#fabric.recordContact(nodeId);
  }

  discover(signal: AbortSignal) {
    return this.#pairing.discover(signal);
  }
  register(code: string, instanceName: string, signal: AbortSignal) {
    return this.#pairing.register(code, instanceName, signal);
  }
  commission(code: string, networkOnly: boolean, signal: AbortSignal) {
    return this.#pairing.commission(code, networkOnly, signal);
  }
  setWiFiCredentials(ssid: string, password: string) {
    return this.#pairing.setWiFiCredentials(ssid, password);
  }
  setThreadDataset(dataset: string) {
    return this.#pairing.setThreadDataset(dataset);
  }
  /** Unpairs a node from the hub's Matter fabric. */
  async removeNode(nodeId: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const removal = this.#require().handler.removeNode(NodeId(BigInt(nodeId)));
    await call(abortable(removal, signal));
  }
}
