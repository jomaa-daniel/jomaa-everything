import "./preinit.js";
import { setTimeout as pause } from "node:timers/promises";
import { Fabric, type MatterOptions, type Running } from "./fabric.js";
import { NodeId } from "@matter/main";
import { DeviceClassification, Matter as MatterModel } from "@matter/main/model";
import { ClusterId, EndpointNumber } from "@matter/main/types";
import { domain } from "../domain-settings.js";
import { call, type Invocation } from "./protocol.js";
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
  readonly discover;
  readonly register;
  readonly commission;
  readonly setWiFiCredentials;
  readonly setThreadDataset;
  #running: Running | null = null;
  #opening: Promise<void> | undefined;
  #closing: Promise<void> | undefined;

  constructor(private readonly opts: MatterOptions) {
    this.#fabric = new Fabric(opts);
    const pairing = new Pairing(() => this.#require(), opts.log);
    this.discover = pairing.discover.bind(pairing);
    this.commission = pairing.commission.bind(pairing);
    this.register = pairing.register.bind(pairing);
    this.setWiFiCredentials = pairing.setWiFiCredentials.bind(pairing);
    this.setThreadDataset = pairing.setThreadDataset.bind(pairing);
  }
  get ready() {
    return this.#running !== null;
  }
  run() {
    return (this.#opening ??= this.#open());
  }
  async #open() {
    const { signal } = this.#stopping;
    const { initialRetryMs, maxRetryMs } = domain.matter;
    const stopped = () => signal.aborted;
    for (let delay = initialRetryMs; !stopped(); delay = Math.min(delay * 2, maxRetryMs)) {
      try {
        const session = await this.#fabric.start();
        if (stopped()) return;
        this.#fabric.monitor(session);
        this.#running = session;
        const nodes = session.handler.getNodeIds().length;
        this.opts.log.info("matter controller started", { storage: this.opts.storagePath, nodes });
        return;
      } catch (err) {
        if (stopped()) return;
        this.#running = null;
        this.opts.log.error("matter controller failed to start", { err, retry_in: String(delay / 1000) + "s" });
        await this.#fabric.teardown();
        await pause(delay, undefined, { signal }).catch((error: unknown) => {
          if (!stopped()) throw error;
        });
      }
    }
  }
  stop() {
    this.#stopping.abort();
    this.#running = null;
    return (this.#closing ??= Promise.resolve(this.#opening).finally(() => this.#fabric.close()));
  }
  /** The running controller's parts; throws until it has started. */
  #require(): Running {
    if (this.#running) return this.#running;
    throw new MatterNotReadyError();
  }

  node(nodeId: number): MatterNode | null {
    const session = this.#running;
    if (!session) return null;
    const key = NodeId(BigInt(nodeId));
    return session.handler.hasNode(key) ? this.#details(session, key) : null;
  }
  #details({ handler }: Running, key: NodeId) {
    const nodeId = Number(key);
    const { available, attributes, is_bridge } = handler.getNodeDetails(key);
    return { ...this.#fabric.inventory.get(nodeId), nodeId, available, attributes, isBridge: is_bridge };
  }
  nodes(): NodeSummary[] {
    const session = this.#require();
    const summaries: NodeSummary[] = [];
    for (const id of session.handler.getNodeIds()) {
      if (session.handler.hasNode(id)) summaries.push(summarize(this.#details(session, id), deviceTypeName));
    }
    return summaries.sort((left, right) => left.nodeId - right.nodeId);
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

  #send(id: number, signal: AbortSignal, send: (handler: Running["handler"], key: NodeId) => Promise<unknown>) {
    signal.throwIfAborted();
    const pending = send(this.#require().handler, NodeId(BigInt(id)));
    return call(abortable(pending, signal));
  }
  async invoke(id: number, endpoint: number, ...[cluster, commandName, data, signal]: Invocation) {
    await this.#send(id, signal, (handler, nodeId) =>
      handler.handleInvoke({
        nodeId,
        endpointId: EndpointNumber(endpoint),
        clusterId: ClusterId(cluster),
        commandName,
        data,
      }),
    );
    this.#fabric.recordContact(id);
  }
  async removeNode(id: number, signal: AbortSignal) {
    await this.#send(id, signal, (handler, key) => handler.removeNode(key));
  }
}
