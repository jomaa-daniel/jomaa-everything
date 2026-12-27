import type { IncomingMessage, ServerResponse } from "node:http";
import type { Scope, Access } from "../accounts.js";
import { HttpError } from "./message.js";

import type { Principal } from "../access/principal.js";

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  signal: AbortSignal;
  principal: Principal | null;
  params: string[];
  url: URL;
  currentAccess: () => Access;
}

export enum Entry {
  Public,
  Session,
  Owner,
  Reporter,
}
export { ScopeId as Capability } from "../accounts.js";
export type Requirement = Entry | Scope;
type Endpoint = (context: RequestContext) => void | Promise<void>;
type Operation = { requires: Requirement; invoke: Endpoint; responseLimit: number | undefined };
type Resource = { pattern: RegExp; methods: Map<string, Operation> };

function compile(path: string) {
  const parts = path
    .split(/(\{\w+\})/)
    .map((piece) => (/^\{\w+\}$/.test(piece) ? "([^/]+)" : piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp("^" + parts.join("") + "$");
}
export function decodeParam(raw: string) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "malformed path");
  }
}

/** Routes bind access policy to the only operation that handles a method and path. */
export class Router {
  readonly #resources = new Map<string, Resource>();
  #add(method: string, path: string, requires: Requirement, invoke: Endpoint, responseLimit?: number) {
    let resource = this.#resources.get(path);
    if (!resource) {
      resource = { pattern: compile(path), methods: new Map() };
      this.#resources.set(path, resource);
    }
    if (resource.methods.has(method)) throw new Error("Duplicate route " + method + " " + path);
    resource.methods.set(method, { requires, invoke, responseLimit });
  }
  get(path: string, requires: Requirement, fn: Endpoint, limit?: number) {
    this.#add("GET", path, requires, fn, limit);
  }
  post(path: string, requires: Requirement, fn: Endpoint) {
    this.#add("POST", path, requires, fn);
  }
  put(path: string, requires: Requirement, fn: Endpoint) {
    this.#add("PUT", path, requires, fn);
  }
  patch(path: string, requires: Requirement, fn: Endpoint) {
    this.#add("PATCH", path, requires, fn);
  }
  delete(path: string, requires: Requirement, fn: Endpoint) {
    this.#add("DELETE", path, requires, fn);
  }

  match(method: string, path: string) {
    let known = false;
    const exact = path.includes("{") ? undefined : this.#resources.get(path)?.methods.get(method);
    if (exact) return { operation: exact, params: [], known: true };
    for (const resource of this.#resources.values()) {
      const m = resource.pattern.exec(path);
      if (!m) continue;
      const operation = resource.methods.get(method);
      if (operation) return { operation, params: m.slice(1), known: true };
      if ([...resource.methods.values()].some((op) => op.requires !== Entry.Public)) known = true;
    }
    return { operation: undefined, params: [], known };
  }
}
