import "./preinit.js";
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
  const type = MatterModel.deviceTypes.find((candidate) => candidate.id === id);
  if (type && DeviceClassification.isUtility(type.classification)) return null;
  return type?.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2") ?? `Device type 0x${id.toString(16)}`;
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
        await sleep(delay, signal);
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
    if (this.#running === null) {
      throw new MatterNotReadyError();
    }
    return this.#running;
  }

  node(nodeId: number): MatterNode | null {
    if (this.#running === null) {
      return null;
    }
    const { handler } = this.#running;
    const id = NodeId(BigInt(nodeId));
    if (!handler.hasNode(id)) {
      return null;
    }
    const d = handler.getNodeDetails(id);
    return {
      nodeId,
      available: d.available,
      isBridge: d.is_bridge,
      attributes: d.attributes,
      ...this.#fabric.inventory.get(nodeId),
    };
  }

  /** Every commissioned node, sorted by id. */
  nodes(): NodeSummary[] {
    return this.#require()
      .handler.getNodeIds()
      .map((id) => this.node(Number(id)))
      .filter((n) => n !== null)
      .map((node) => summarize(node, deviceTypeName))
      .sort((a, b) => a.nodeId - b.nodeId);
  }

  /** Saves the node's display name in this hub. */
  rename(nodeId: number, name: string): Promise<NodeSummary> {
    return Promise.resolve().then(() => {
      const { handler } = this.#require();
      if (!handler.hasNode(NodeId(BigInt(nodeId)))) throw new MatterError("Matter node is not paired with this hub");
      this.#fabric.inventory.rename(nodeId, name);
      const node = this.node(nodeId);
      if (node === null) throw new MatterError("Matter node is not paired with this hub");
      return summarize(node, deviceTypeName);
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
    await call(
      abortable(
        handler.handleInvoke({
          nodeId: NodeId(BigInt(nodeId)),
          endpointId: EndpointNumber(endpoint),
          clusterId: ClusterId(cluster),
          commandName: command,
          data: payload,
        }),
        signal,
      ),
    );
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
    const { handler } = this.#require();
    await call(abortable(handler.removeNode(NodeId(BigInt(nodeId))), signal));
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}
