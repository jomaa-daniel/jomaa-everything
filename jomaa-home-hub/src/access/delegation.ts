import type { IncomingMessage } from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isObject, parseJson } from "../json.js";
import { requestBody } from "../request-body.js";
import type { Scope } from "../accounts.js";
import type { NodeCatalog, NodeConfig } from "../nodes.js";
import { NodeError } from "./homes.js";
import { Delegation } from "./principal.js";

export const delegationHeader = "x-jomaa-delegation";
const signatureDomain = "jomaa-node-request-v2:";
const digest = (body: Buffer) => createHash("sha256").update(body).digest("hex");

export class NodeKeys {
  constructor(
    private readonly keys: NodeJS.ProcessEnv,
    private readonly minimum: number,
  ) {}
  require({ secretEnv }: NodeConfig) {
    const key = secretEnv ? this.keys[secretEnv] : undefined;
    if (!key || key.length < this.minimum) throw new NodeError(503, "Node key is not provisioned");
    return key;
  }
}

function sign(key: string, payload: string) {
  return createHmac("sha256", key).update(signatureDomain).update(payload).digest();
}

function authenticate(header: unknown, key: string) {
  if (typeof header !== "string") throw new NodeError(403, "A delegated request is required");
  const invalid = new NodeError(403, "Invalid delegated request");
  const [payload, proof, tail] = header.split(".", 3);
  if (!payload || !proof || tail !== undefined) throw invalid;
  const actual = Buffer.from(proof, "base64url"),
    expected = sign(key, payload);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalid;
  let claims: unknown;
  try {
    claims = parseJson(Buffer.from(payload, "base64url").toString());
  } catch {
    throw invalid;
  }
  if (!isObject(claims)) throw invalid;
  return claims;
}

function invalidClaim() {
  return new NodeError(403, "Invalid or expired delegated request");
}

export class DelegatedRequests {
  readonly #used = new Map<string, number>();
  readonly #keys: NodeKeys;
  constructor(
    private readonly config: NodeCatalog,
    env: NodeJS.ProcessEnv,
    private readonly clock: () => number,
  ) {
    this.#keys = new NodeKeys(env, config.transport.secretMinLength);
  }
  checkProvisioned(node: NodeConfig) {
    this.#keys.require(node);
  }

  #metadata(req: IncomingMessage, destination: NodeConfig, scope: Scope, url: string) {
    const { headers, method = "GET" } = req;
    return {
      issuer: this.config.defaultNode,
      node: destination.id,
      scope,
      method,
      url,
      contentType: headers["content-type"] ?? "",
      range: headers.range ?? "",
      ifMatch: headers["if-match"],
    };
  }
  #deadline(time: number) {
    return time + this.config.transport.delegationLifetimeSeconds * 1000;
  }

  async outgoing(req: IncomingMessage, destination: NodeConfig, scope: Scope, path: string) {
    const key = this.#keys.require(destination);
    const bytes = await requestBody(req, this.config.transport.maxRequestBytes);
    const meta = this.#metadata(req, destination, scope, path);

    const claims = {
      ...meta,
      body: digest(bytes),
      expires: this.#deadline(this.clock()),
      nonce: randomBytes(16).toString("hex"),
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const proof = sign(key, payload).toString("base64url");
    const headers: Record<string, string> = {
      [delegationHeader]: payload + "." + proof,
      "accept-encoding": "identity",
    };
    if (meta.contentType) headers["content-type"] = meta.contentType;
    if (meta.ifMatch !== undefined) headers["if-match"] = meta.ifMatch;
    if (meta.range) headers["range"] = meta.range;
    const body = bytes.length ? { body: new Uint8Array(bytes) } : {};
    return { method: meta.method, headers, ...body };
  }

  async verify(req: IncomingMessage, local: NodeConfig, scope: Scope) {
    if (!local.enabled || !local.scopes.includes(scope))
      throw new NodeError(403, "This node does not allow this capability");
    const claims = authenticate(req.headers[delegationHeader], this.#keys.require(local));
    const expected = this.#metadata(req, local, scope, req.url ?? "/");
    for (const [field, value] of Object.entries(expected)) if (claims[field] !== value) throw invalidClaim();
    const { nonce, expires, body } = claims;
    if (typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce)) throw invalidClaim();
    if (typeof expires !== "number" || !Number.isSafeInteger(expires)) throw invalidClaim();
    const now = this.clock();
    if (expires <= now || expires > this.#deadline(now)) throw invalidClaim();
    const bytes = await requestBody(req, this.config.transport.maxRequestBytes);
    if (body !== digest(bytes)) throw new NodeError(403, "Invalid delegated request body");
    return this.#consume(scope, nonce, expires);
  }
  #consume(scope: Scope, nonce: string, expires: number) {
    // Body reads may finish after expiry or another request with the same nonce.
    const now = this.clock();
    if (now >= expires) throw invalidClaim();
    for (const [id, expiry] of this.#used) {
      if (expiry <= now) this.#used.delete(id);
    }
    if (this.#used.has(nonce)) throw new NodeError(403, "Delegated request already used");
    if (this.#used.size >= this.config.transport.replayLimit)
      throw new NodeError(503, "Node authorization capacity reached");
    this.#used.set(nonce, expires);
    return new Delegation(scope);
  }
}
