import type { IncomingMessage, ServerResponse } from "node:http";
import type { Principal } from "../access/principal.js";
import type { Scope } from "../accounts.js";
import { HttpError, writeJSON } from "./message.js";

export { ScopeId as Capability } from "../accounts.js";
export enum Entry {
  Public,
  Session,
  Owner,
  Reporter,
}
export type Requirement = Entry | Scope;
export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  signal: AbortSignal;
  principal: Principal | null;
  params: string[];
  url: URL;
  canContinue: () => boolean;
}
type Invoke = (context: RequestContext) => void | Promise<void>;
type Action = (context: RequestContext) => object | Promise<object>;
type Operation = { requires: Requirement; invoke: Invoke; responseLimit?: number | undefined };
enum Verb {
  Read = "GET",
  Create = "POST",
  Replace = "PUT",
  Modify = "PATCH",
  Remove = "DELETE",
}
const methods = new Map<string, Verb>(Object.values(Verb).map((verb) => [verb, verb]));
type Route = { method: Verb; pattern: RegExp; operation: Operation };

export function decodeParam(encoded: string) {
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, "malformed path");
  }
}

function pattern(path: string) {
  const pieces = path
    .split("/")
    .map((segment) => (/^\{\w+\}$/.test(segment) ? "([^/]+)" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp("^" + pieces.join("/") + "$");
}

/** A fixed path takes precedence over a matching parameter in a route template. */
export class Router {
  readonly #entries: Route[] = [];
  #bind(method: Verb, path: string, operation: Operation) {
    const matcher = pattern(path);
    if (this.#entries.some((r) => r.method === method && r.pattern.source === matcher.source))
      throw new Error("Duplicate route " + method + " " + path);
    const route = { method, pattern: matcher, operation };
    if (path.includes("{")) this.#entries.push(route);
    else this.#entries.unshift(route);
  }
  stream(path: string, requires: Scope, invoke: Invoke, responseLimit?: number) {
    this.#bind(Verb.Read, path, { requires, invoke, responseLimit });
  }
  json(requires: Requirement, base = "", { noStore = false } = {}) {
    const bind = (method: Verb) => (suffix: string, run: Action, status?: 200 | 201 | 202) => {
      this.#bind(method, base + suffix, {
        requires,
        async invoke(ctx) {
          if (noStore) ctx.res.setHeader("Cache-Control", "no-store");
          const body = await run(ctx);
          writeJSON(ctx.res, status ?? ctx.res.statusCode, body);
        },
      });
    };
    return {
      get: bind(Verb.Read),
      post: bind(Verb.Create),
      put: bind(Verb.Replace),
      patch: bind(Verb.Modify),
      delete: bind(Verb.Remove),
    };
  }
  match(method: string, path: string) {
    const verb = methods.get(method);
    let known = false;
    for (const route of this.#entries) {
      const match = route.pattern.exec(path);
      if (!match) continue;
      if (route.method === verb) return { operation: route.operation, params: match.slice(1), known: true };
      known ||= route.operation.requires !== Entry.Public;
    }
    return { operation: undefined, params: [], known };
  }
}
