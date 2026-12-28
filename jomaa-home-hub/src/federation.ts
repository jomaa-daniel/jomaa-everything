import { Homes, NodeError } from "./access/homes.js";
export { NodeError };
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Scope, Access } from "./accounts.js";
import { catalog, type NodeCatalog, type NodeConfig } from "./nodes.js";
import { BodyLimitError, requestBody } from "./request-body.js";

export const nodeQuery = "node";
export const delegationHeader = "x-jomaa-delegation";
const signatureDomain = "jomaa-node-request-v2:";

interface Authorization {
  issuer: string;
  node: string;
  scope: Scope;
  method: string;
  url: string;
  contentType: string;
  range: string;
  body: string;
  expires: number;
  nonce: string;
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function mac(key: string, claims: string): Buffer {
  return createHmac("sha256", key)
    .update(signatureDomain + claims)
    .digest();
}

/** Capability-based request delegation to an installation from the shared catalog. */
export class Federation extends Homes {
  readonly #used = new Map<string, number>();
  now: () => number = Date.now;

  constructor(
    config: NodeCatalog = catalog,
    node = config.defaultNode,
    private readonly keys: NodeJS.ProcessEnv = process.env,
    private readonly transport: typeof fetch = fetch,
  ) {
    super(config, node);
    if (this.local.mode === "node" && this.local.enabled) this.#key(this.local);
  }

  async authenticate(req: IncomingMessage, scope: Scope): Promise<void> {
    if (!this.local.enabled || !this.local.scopes.includes(scope))
      throw new NodeError(403, "This node does not allow this capability");
    const header = req.headers[delegationHeader];
    if (typeof header !== "string") throw new NodeError(403, "A delegated request is required");
    const parts = header.split(".");
    const encoded = parts[0] ?? "";
    const signature = Buffer.from(parts[1] ?? "", "base64url");
    const expected = mac(this.#key(this.local), encoded);
    if (parts.length !== 2 || signature.length !== expected.length || !timingSafeEqual(signature, expected))
      throw new NodeError(403, "Invalid delegated request");
    let claims: Authorization | null;
    try {
      claims = JSON.parse(Buffer.from(encoded, "base64url").toString()) as Authorization | null;
    } catch {
      throw new NodeError(403, "Invalid delegated request");
    }
    const now = this.now();
    if (
      claims === null ||
      claims.issuer !== this.config.defaultNode ||
      claims.node !== this.local.id ||
      claims.scope !== scope ||
      claims.method !== req.method ||
      claims.url !== req.url ||
      claims.contentType !== (req.headers["content-type"] ?? "") ||
      claims.range !== (req.headers.range ?? "") ||
      !Number.isSafeInteger(claims.expires) ||
      claims.expires <= now ||
      claims.expires > now + this.config.transport.delegationLifetimeSeconds * 1000 ||
      typeof claims.nonce !== "string" ||
      !/^[a-f0-9]{32}$/.test(claims.nonce)
    )
      throw new NodeError(403, "Invalid or expired delegated request");
    const body = await requestBody(req, this.config.transport.maxRequestBytes);
    if (claims.body !== hash(body)) throw new NodeError(403, "Invalid delegated request body");
    for (const [nonce, expiry] of this.#used) if (expiry <= now) this.#used.delete(nonce);
    if (this.#used.has(claims.nonce)) throw new NodeError(403, "Delegated request already used");
    if (this.#used.size >= this.config.transport.replayLimit)
      throw new NodeError(503, "Node authorization capacity reached");
    this.#used.set(claims.nonce, claims.expires);
  }

  async forward(
    req: IncomingMessage,
    res: ServerResponse,
    node: NodeConfig,
    scope: Scope,
    signal: AbortSignal,
    responseLimit = this.config.transport.maxResponseBytes,
    currentAccess?: () => Access,
  ): Promise<void> {
    if (this.local.mode !== "gateway" || node.mode !== "node" || !node.hostname)
      throw new NodeError(403, "This node cannot forward requests");
    const key = this.#key(node);
    const body = await requestBody(req, this.config.transport.maxRequestBytes);
    const url = new URL(req.url ?? "/", "http://hub");
    url.searchParams.delete(nodeQuery);
    const path = url.pathname + url.search;
    const contentType = req.headers["content-type"] ?? "";
    const claims: Authorization = {
      issuer: this.local.id,
      node: node.id,
      scope,
      method: req.method ?? "GET",
      url: path,
      contentType,
      range: req.headers.range ?? "",
      body: hash(body),
      expires: this.now() + this.config.transport.delegationLifetimeSeconds * 1000,
      nonce: randomBytes(16).toString("hex"),
    };
    const encoded = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const headers: Record<string, string> = {
      [delegationHeader]: `${encoded}.${mac(key, encoded).toString("base64url")}`,
      "accept-encoding": "identity",
    };
    if (contentType) headers["content-type"] = contentType;
    if (claims.range) headers["range"] = claims.range;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.config.transport.requestTimeoutSeconds * 1000)]);
    let response: Response;
    try {
      response = await this.transport(`https://${node.hostname}${path}`, {
        method: claims.method,
        headers,
        ...(body.length ? { body: new Uint8Array(body) } : {}),
        redirect: "manual",
        signal: deadline,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new NodeError(502, "Node returned a redirect");
      }
      res.statusCode = response.status;
      for (const name of ["content-type", "retry-after", "content-length", "content-range", "accept-ranges"]) {
        if (name === "content-length" && response.headers.has("content-encoding")) continue;
        const value = response.headers.get(name);
        if (value !== null) res.setHeader(name, value);
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Jomaa-Node", node.id);
      let size = 0;
      if (response.body) {
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        const stream = response.headers.get("content-type")?.split(";")[0] === "text/event-stream";
        try {
          for (;;) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if (stream && currentAccess && currentAccess() !== "allowed") {
              res.end("event: denied\ndata: {}\n\n");
              return;
            }
            size += chunk.length;
            if (size > responseLimit) throw new NodeError(502, "Node response too large");
            if (!res.write(chunk)) await once(res, "drain", { signal: deadline });
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
      }
      res.end();
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof NodeError || error instanceof BodyLimitError) throw error;
      throw new NodeError(deadline.aborted ? 504 : 502, "Node request failed");
    }
  }

  #key(node: NodeConfig): string {
    const key = node.secretEnv ? this.keys[node.secretEnv] : undefined;
    if (!key || key.length < this.config.transport.secretMinLength)
      throw new NodeError(503, "Node key is not provisioned");
    return key;
  }
}
