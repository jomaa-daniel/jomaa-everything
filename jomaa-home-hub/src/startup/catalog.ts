import { positive, section } from "./schema.js";
import { isScope, scopes, type Scope } from "../accounts.js";
import { Fields, isObject, parseJson } from "../json.js";

export interface NodeConfig {
  id: string;
  name: string;
  enabled: boolean;
  mode: "gateway" | "node";
  hostname: string | null;
  tunnelName: string | null;
  secretEnv: string | null;
  deploySecret: string;
  scopes: Scope[];
  publicRoutes: [string, string][];
  modules: string[] | null;
  moduleOverrides: Record<string, unknown>;
}

export interface NodeCatalog {
  defaultNode: string;
  identityFile: string;
  routing: Record<Scope, "account" | "request">;
  transport: {
    requestTimeoutSeconds: number;
    maxRequestBytes: number;
    maxResponseBytes: number;
    delegationLifetimeSeconds: number;
    secretMinLength: number;
    replayLimit: number;
  };
  nodes: NodeConfig[];
}

const nodeKeys = [
  "id",
  "name",
  "enabled",
  "mode",
  "hostname",
  "tunnelName",
  "secretEnv",
  "deploySecret",
  "scopes",
  "publicRoutes",
  "modules",
  "moduleOverrides",
];
const nodeID = /^[a-z0-9][a-z0-9-]*$/;
const envName = /^[A-Z][A-Z0-9_]*$/;
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export const Routing = { Account: "account", Request: "request" } as const;

function names(input: unknown, section: string) {
  const values = new Set<string>();
  const problem = () => new Error(section + " must be unique nonempty strings");
  if (!Array.isArray(input)) throw problem();
  for (const item of input) {
    if (typeof item !== "string" || !item.length || values.has(item)) throw problem();
    values.add(item);
  }
  return [...values];
}

function publicRoute(pair: unknown): [string, string] {
  if (Array.isArray(pair) && pair.length === 2) {
    const verb: unknown = pair[0],
      path: unknown = pair[1];
    if (typeof verb === "string" && /^[A-Z]+$/.test(verb) && typeof path === "string" && /^\/[^?#]*$/.test(path))
      return [verb, path];
  }
  throw new Error("publicRoutes must be exact method/path pairs");
}
function modulesFor(config: Fields, required: boolean) {
  const raw = config.value("modules");
  const modules = raw === null ? null : names(raw, "node modules");
  if (required && !modules) throw new Error("nodes require an explicit module allowlist");
  const moduleOverrides = config.value("moduleOverrides");
  if (!isObject(moduleOverrides) || !Object.values(moduleOverrides).every(isObject))
    throw new Error("moduleOverrides must map module names to declaration fields");
  if (modules)
    for (const key of Object.keys(moduleOverrides)) {
      if (!modules.includes(key)) throw new Error("moduleOverrides may only name selected modules");
    }
  return { modules, moduleOverrides };
}
function nodeConfig(raw: unknown): NodeConfig {
  const fields = new Fields(raw, "node").exact(...nodeKeys);
  const mode = fields.string("mode"),
    enabled = fields.bool("enabled"),
    id = fields.string("id") ?? "",
    name = fields.string("name") ?? "";
  if (!nodeID.test(id) || !name.trim() || enabled === null || (mode !== "gateway" && mode !== "node"))
    throw new Error("invalid node identity, name, enabled or mode");
  function connection(value: string | null, pattern: RegExp) {
    if (value === null ? mode === "node" : !pattern.test(value))
      throw new Error("invalid node hostname, tunnelName, secretEnv or deploySecret");
    return value;
  }
  const deploySecret = fields.string("deploySecret") ?? "";
  connection(deploySecret, envName);
  const granted: Scope[] = [];
  for (const capability of names(fields.value("scopes"), "node scopes")) {
    if (!isScope(capability)) throw new Error("unknown node scope " + capability);
    granted.push(capability);
  }
  const routes = fields.value("publicRoutes");
  if (!Array.isArray(routes)) throw new Error("publicRoutes must be a list");
  return {
    id,
    name,
    mode,
    enabled,
    deploySecret,
    hostname: connection(fields.string("hostname"), hostname),
    tunnelName: connection(fields.string("tunnelName"), /^[A-Za-z0-9][A-Za-z0-9_-]*$/),
    secretEnv: connection(fields.string("secretEnv"), envName),
    scopes: granted,
    publicRoutes: routes.map(publicRoute),
    ...modulesFor(fields, mode === "node"),
  };
}

function verifyHomes(nodes: NodeConfig[], defaultNode: string) {
  for (const column of ["id", "hostname", "tunnelName", "secretEnv", "deploySecret"] as const) {
    const used = new Set<string>();
    for (const node of nodes) {
      const value = node[column];
      if (value === null) continue;
      if (used.has(value)) throw new Error("node " + column + " must be unique");
      used.add(value);
    }
  }
  const [gateway, ...rest] = nodes.filter((item) => item.mode === "gateway");
  if (!gateway?.enabled || gateway.id !== defaultNode || rest.length)
    throw new Error("defaultNode must name the single enabled gateway");
}

function parseRouting(raw: unknown): NodeCatalog["routing"] {
  const rules = new Fields(raw, "routing").exact(...scopes.map(({ id }) => id));
  const values = scopes.map(({ id }) => {
    const policy = rules.string(id);
    if (policy !== Routing.Account && policy !== Routing.Request) throw new Error("invalid routing policy for " + id);
    return [id, policy] as const;
  });
  return Object.fromEntries(values) as NodeCatalog["routing"];
}
const readTransport = section<NodeCatalog["transport"]>({
  requestTimeoutSeconds: positive,
  maxRequestBytes: positive,
  maxResponseBytes: positive,
  delegationLifetimeSeconds: positive,
  secretMinLength: positive,
  replayLimit: positive,
});
function transportSettings(raw: unknown) {
  const limits = readTransport(raw, "transport");
  if (limits.secretMinLength < 32) throw new Error("transport.secretMinLength must be at least 32");
  return limits;
}
export function parseCatalog(text: string): NodeCatalog {
  const root = new Fields(parseJson(text), "node catalog").exact(
    "defaultNode",
    "identityFile",
    "routing",
    "transport",
    "nodes",
  );
  const defaultNode = root.string("defaultNode") ?? "",
    identityFile = root.string("identityFile");
  if (!identityFile || identityFile.includes("/") || [".", ".."].includes(identityFile))
    throw new Error("identityFile must be a file name");
  const entries = root.value("nodes");
  if (!Array.isArray(entries) || !entries.length) throw new Error("nodes must be a nonempty list");
  const nodes = entries.map(nodeConfig);
  verifyHomes(nodes, defaultNode);
  return {
    defaultNode,
    identityFile,
    nodes,
    routing: parseRouting(root.value("routing")),
    transport: transportSettings(root.value("transport")),
  };
}
