import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Homes, NodeError } from "./access/homes.js";
import { DelegatedRequests } from "./access/delegation.js";
import type { Scope, Access } from "./accounts.js";
import { catalog, type NodeCatalog, type NodeConfig } from "./nodes.js";
import { BodyLimitError } from "./request-body.js";
export { delegationHeader } from "./access/delegation.js";
export { NodeError };
export const nodeQuery = "node";

function setResponse(res: ServerResponse, response: Response, node: NodeConfig) {
  res.statusCode = response.status;
  const headers = response.headers;
  for (const name of ["content-type", "retry-after", "content-range", "accept-ranges"]) {
    const value = headers.get(name);
    if (value !== null) res.setHeader(name, value);
  }
  const length = headers.get("content-length");
  if (length !== null && !headers.has("content-encoding")) res.setHeader("content-length", length);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Jomaa-Node", node.id);
}

async function relay(
  response: Response,
  res: ServerResponse,
  node: NodeConfig,
  remaining: number,
  deadline: AbortSignal,
  check?: () => Access,
) {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new NodeError(502, "Node returned a redirect");
  }
  setResponse(res, response, node);
  if (response.body) {
    const events = response.headers.get("content-type")?.split(";")[0] === "text/event-stream";
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const packet = await reader.read();
        if (packet.done) break;
        if (events && check && check() !== "allowed") {
          res.end("event: denied\ndata: {}\n\n");
          return;
        }
        remaining -= packet.value.byteLength;
        if (remaining < 0) throw new NodeError(502, "Node response too large");
        if (!res.write(packet.value)) await once(res, "drain", { signal: deadline });
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  res.end();
}

export class Federation extends Homes {
  now: () => number = Date.now;
  readonly #requests: DelegatedRequests;
  constructor(
    config: NodeCatalog = catalog,
    node = config.defaultNode,
    keys: NodeJS.ProcessEnv = process.env,
    private readonly transport: typeof fetch = fetch,
  ) {
    super(config, node);
    this.#requests = new DelegatedRequests(config, keys, () => this.now());
    if (this.local.enabled && this.local.mode === "node") this.#requests.checkProvisioned(this.local);
  }
  authenticate(req: IncomingMessage, scope: Scope) {
    return this.#requests.verify(req, this.local, scope);
  }
  async forward(
    req: IncomingMessage,
    res: ServerResponse,
    node: NodeConfig,
    scope: Scope,
    signal: AbortSignal,
    responseLimit = this.config.transport.maxResponseBytes,
    currentAccess?: () => Access,
  ) {
    if (this.local.mode !== "gateway" || node.mode !== "node" || !node.hostname)
      throw new NodeError(403, "This node cannot forward requests");
    const url = new URL(req.url ?? "/", "http://hub");
    url.searchParams.delete(nodeQuery);
    const path = url.pathname + url.search;
    const init = await this.#requests.outgoing(req, node, scope, path);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.config.transport.requestTimeoutSeconds * 1000)]);
    try {
      const response = await this.transport("https://" + node.hostname + path, {
        ...init,
        redirect: "manual",
        signal: deadline,
      });
      await relay(response, res, node, responseLimit, deadline, currentAccess);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof NodeError || error instanceof BodyLimitError) throw error;
      throw new NodeError(deadline.aborted ? 504 : 502, "Node request failed");
    }
  }
}
