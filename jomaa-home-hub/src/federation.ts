import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { DelegatedRequests } from "./access/delegation.js";
import { Homes, NodeError } from "./access/homes.js";
import type { Scope } from "./accounts.js";
import { catalog, NodeMode, type NodeCatalog, type NodeConfig } from "./nodes.js";
import { eventStream, withTimeout } from "./http/message.js";
import { BodyLimitError } from "./request-body.js";
export { delegationHeader } from "./access/delegation.js";
export { NodeError };

export const nodeQuery = "node";
export function requestedNode({ searchParams }: URL) {
  const [node, extra] = searchParams.getAll(nodeQuery);
  if (extra !== undefined) throw new NodeError(400, "Select one node");
  return node ?? null;
}

function destination(local: NodeConfig, remote: NodeConfig, req: IncomingMessage) {
  if (local.mode !== NodeMode.Gateway || remote.mode !== NodeMode.Node || !remote.hostname)
    throw new NodeError(403, "This node cannot forward requests");
  const url = new URL(req.url ?? "/", "http://hub");
  url.searchParams.delete(nodeQuery);
  const path = url.pathname + url.search;
  return { path, href: "https://" + remote.hostname + path };
}

function forwardHeaders(res: ServerResponse, node: NodeConfig, { status, headers }: Response) {
  const allowed = ["content-type", "retry-after", "content-range", "accept-ranges"];
  if (!headers.has("content-encoding")) allowed.push("content-length");
  res.statusCode = status;
  for (const name of allowed) {
    const value = headers.get(name);
    if (value !== null) res.setHeader(name, value);
  }
  res.setHeader("X-Jomaa-Node", node.id);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
}

async function relay(
  response: Response,
  res: ServerResponse,
  node: NodeConfig,
  limit: number,
  signal: AbortSignal,
  canContinue: () => boolean,
) {
  const { status, body } = response;
  if (status >= 300 && status < 400) {
    await body?.cancel();
    throw new NodeError(502, "Node returned a redirect");
  }
  forwardHeaders(res, node, response);
  const type = response.headers.get("content-type")?.split(";", 1)[0];
  const events = type === eventStream.contentType;
  let size = 0;
  if (body) {
    const packets: AsyncIterable<Uint8Array> = body;
    for await (const packet of packets) {
      if (events && !canContinue()) {
        res.end(eventStream.denied);
        return;
      }
      size += packet.byteLength;
      if (size > limit) throw new NodeError(502, "Node response too large");
      if (!res.write(packet)) await once(res, "drain", { signal });
    }
  }
  res.end();
}

export class Federation extends Homes {
  readonly #delegations: DelegatedRequests;
  now: () => number = Date.now;
  constructor(
    config: NodeCatalog = catalog,
    node = config.defaultNode,
    keys: NodeJS.ProcessEnv = process.env,
    private readonly transport: typeof fetch = fetch,
  ) {
    super(config, node);
    this.#delegations = new DelegatedRequests(config, keys, () => this.now());
    if (this.local.mode === NodeMode.Node && this.local.enabled) this.#delegations.checkProvisioned(this.local);
  }
  authenticate(req: IncomingMessage, scope: Scope) {
    return this.#delegations.verify(req, this.local, scope);
  }
  async forward(
    req: IncomingMessage,
    res: ServerResponse,
    node: NodeConfig,
    scope: Scope,
    signal: AbortSignal,
    canContinue: () => boolean,
    responseLimit = this.config.transport.maxResponseBytes,
  ) {
    const { path, href } = destination(this.local, node, req);
    const request = await this.#delegations.outgoing(req, node, scope, path);
    const deadline = withTimeout(signal, this.config.transport.requestTimeoutSeconds * 1000);
    try {
      const remote = await this.transport(href, { ...request, redirect: "manual", signal: deadline });
      await relay(remote, res, node, responseLimit, deadline, canContinue);
    } catch (reason) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (reason instanceof NodeError || reason instanceof BodyLimitError) throw reason;
      const status = deadline.aborted ? 504 : 502;
      throw new NodeError(status, "Node request failed");
    }
  }
}
