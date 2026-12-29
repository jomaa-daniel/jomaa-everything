import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Scope } from "../accounts.js";
import { isObject, parseJson } from "../json.js";
import type { NodeCatalog, NodeConfig } from "../nodes.js";
import { requestBody } from "../request-body.js";
import { Delegation } from "./principal.js";
import { NodeError } from "./homes.js";

export const delegationHeader = "x-jomaa-delegation";
const signatureDomain = "jomaa-node-request-v2:";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** The gateway signs exactly the metadata the destination will check. */
function envelope(req: IncomingMessage, node: NodeConfig, scope: Scope, path: string, issuer: string) {
  return {
    issuer,
    node: node.id,
    scope,
    method: req.method ?? "GET",
    url: path,
    contentType: req.headers["content-type"] ?? "",
    range: req.headers.range ?? "",
    ifMatch: req.headers["if-match"],
  };
}

export class NodeKeys {
  constructor(
    private readonly keys: NodeJS.ProcessEnv,
    private readonly minimum: number,
  ) {}
  require(node: NodeConfig) {
    const name = node.secretEnv;
    const secret = name && this.keys[name];
    if (secret && secret.length >= this.minimum) return secret;
    throw new NodeError(503, "Node key is not provisioned");
  }
}

function signature(secret: string, payload: string) {
  return createHmac("sha256", secret).update(signatureDomain).update(payload).digest();
}
function verifyHeader(header: unknown, key: string) {
  if (typeof header !== "string") throw new NodeError(403, "A delegated request is required");
  const [data, proof, extra] = header.split(".");
  const invalid = new NodeError(403, "Invalid delegated request");
  if (!data || !proof || extra !== undefined) throw invalid;
  const presented = Buffer.from(proof, "base64url");
  const expected = signature(key, data);
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) throw invalid;
  try {
    const fields = parseJson(Buffer.from(data, "base64url").toString("utf8"));
    if (isObject(fields)) return fields;
  } catch {
    throw invalid;
  }
  throw invalid;
}

export class DelegatedRequests {
  readonly #seen = new Map<string, number>();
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
  #deadline(time: number) {
    return time + 1000 * this.config.transport.delegationLifetimeSeconds;
  }
  async outgoing(req: IncomingMessage, destination: NodeConfig, scope: Scope, path: string) {
    const key = this.#keys.require(destination);
    const bytes = await requestBody(req, this.config.transport.maxRequestBytes);
    const request = envelope(req, destination, scope, path, this.config.defaultNode);
    const claims = {
      ...request,
      body: digest(bytes),
      expires: this.#deadline(this.clock()),
      nonce: randomBytes(16).toString("hex"),
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const headers: Record<string, string> = {
      [delegationHeader]: payload + "." + signature(key, payload).toString("base64url"),
      "accept-encoding": "identity",
    };
    if (request.contentType) headers["content-type"] = request.contentType;
    if (request.ifMatch !== undefined) headers["if-match"] = request.ifMatch;
    if (request.range) headers["range"] = request.range;
    return { method: request.method, headers, ...(bytes.length ? { body: new Uint8Array(bytes) } : {}) };
  }
  async verify(req: IncomingMessage, local: NodeConfig, scope: Scope) {
    if (!(local.enabled && local.scopes.includes(scope)))
      throw new NodeError(403, "This node does not allow this capability");
    const claims = verifyHeader(req.headers[delegationHeader], this.#keys.require(local));
    const expected = envelope(req, local, scope, req.url ?? "/", this.config.defaultNode);
    const expires = claims["expires"],
      nonce = claims["nonce"];
    const now = this.clock();
    const expired = () => new NodeError(403, "Invalid or expired delegated request");
    if (
      typeof expires !== "number" ||
      !Number.isSafeInteger(expires) ||
      expires <= now ||
      expires > this.#deadline(now)
    )
      throw expired();
    if (typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce)) throw expired();
    for (const [field, value] of Object.entries(expected)) if (claims[field] !== value) throw expired();
    const bytes = await requestBody(req, this.config.transport.maxRequestBytes);
    if (digest(bytes) !== claims["body"]) throw new NodeError(403, "Invalid delegated request body");
    if (expires <= this.clock()) throw expired();
    this.#claim(nonce, expires);
    return new Delegation(scope);
  }
  #claim(nonce: string, expires: number) {
    const now = this.clock();
    for (const [key, until] of this.#seen) if (until <= now) this.#seen.delete(key);
    if (this.#seen.has(nonce)) throw new NodeError(403, "Delegated request already used");
    if (this.#seen.size >= this.config.transport.replayLimit)
      throw new NodeError(503, "Node authorization capacity reached");
    this.#seen.set(nonce, expires);
  }
}
