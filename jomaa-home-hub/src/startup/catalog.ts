import { positive, section, fileName } from "./schema.js";
import { isScope, scopes, routingPolicy, type Scope } from "../access/protocol.js";
import { Fields, isObject, parseJson } from "../json.js";

export const NodeMode = { Gateway: "gateway", Node: "node" } as const;

export interface NodeConfig {
  id: string;
  name: string;
  enabled: boolean;
  mode: (typeof NodeMode)[keyof typeof NodeMode];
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
  routing: Record<Scope, ReturnType<typeof routingPolicy>>;
  transport: ReturnType<typeof readTransport>;
  nodes: NodeConfig[];
}

const nodeID = /^[a-z0-9][a-z0-9-]*$/;
const envName = /^[A-Z][A-Z0-9_]*$/;
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

function names(raw: unknown, label: string) {
  const invalid = () => new Error(label + " must be unique nonempty strings");
  if (!Array.isArray(raw)) throw invalid();
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string" || !value || seen.has(value)) throw invalid();
    seen.add(value);
  }
  return [...seen];
}

function routes(raw: unknown): [string, string][] {
  if (!Array.isArray(raw)) throw new Error("publicRoutes must be a list");
  return raw.map((pair: unknown) => {
    const invalid = () => new Error("publicRoutes must be exact method/path pairs");
    if (!Array.isArray(pair) || pair.length !== 2) throw invalid();
    const method: unknown = pair[0],
      path: unknown = pair[1];
    if (typeof method !== "string" || !/^[A-Z]+$/.test(method) || typeof path !== "string" || !/^\/[^?#]*$/.test(path))
      throw invalid();
    return [method, path];
  });
}

function readModules(fields: Fields, required: boolean) {
  const raw = fields.value("modules");
  const modules = raw === null ? null : names(raw, "node modules");
  if (required && !modules) throw new Error("nodes require an explicit module allowlist");
  const moduleOverrides = fields.value("moduleOverrides");
  if (!isObject(moduleOverrides) || !Object.values(moduleOverrides).every(isObject))
    throw new Error("moduleOverrides must map module names to declaration fields");
  if (modules && Object.keys(moduleOverrides).some((key) => !modules.includes(key)))
    throw new Error("moduleOverrides may only name selected modules");
  return { modules, moduleOverrides };
}

function nodeConfig(raw: unknown): NodeConfig {
  const node = new Fields(raw, "node").exact(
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
  );
  const mode = node.string("mode"),
    enabled = node.bool("enabled"),
    id = node.string("id"),
    name = node.string("name");
  if (
    !id ||
    !nodeID.test(id) ||
    !name?.trim() ||
    enabled === null ||
    (mode !== NodeMode.Node && mode !== NodeMode.Gateway)
  )
    throw new Error("invalid node identity, name, enabled or mode");
  const remote = mode === NodeMode.Node;
  function connection(value: string | null, pattern: RegExp) {
    if (value === null && !remote) return null;
    if (!value || !pattern.test(value)) throw new Error("invalid node hostname, tunnelName, secretEnv or deploySecret");
    return value;
  }
  const deploySecret = node.string("deploySecret") ?? "";
  connection(deploySecret, envName);
  const granted = names(node.value("scopes"), "node scopes").map((value) => {
    if (!isScope(value)) throw new Error("unknown node scope " + value);
    return value;
  });
  const publicRoutes = routes(node.value("publicRoutes"));
  return {
    id,
    name,
    mode,
    enabled,
    deploySecret,
    hostname: connection(node.string("hostname"), hostname),
    tunnelName: connection(node.string("tunnelName"), /^[A-Za-z0-9][A-Za-z0-9_-]*$/),
    secretEnv: connection(node.string("secretEnv"), envName),
    scopes: granted,
    publicRoutes,
    ...readModules(node, remote),
  };
}

function homes(raw: unknown, defaultNode: string) {
  if (!Array.isArray(raw) || !raw.length) throw new Error("nodes must be a nonempty list");
  const nodes = raw.map(nodeConfig);
  function unique(label: string, read: (node: NodeConfig) => string | null) {
    const values = nodes.map(read).filter((value) => value !== null);
    if (values.length !== new Set(values).size) throw new Error("node " + label + " must be unique");
  }
  unique("id", (node) => node.id);
  unique("hostname", (node) => node.hostname);
  unique("tunnelName", (node) => node.tunnelName);
  unique("secretEnv", (node) => node.secretEnv);
  unique("deploySecret", (node) => node.deploySecret);
  const gateways = nodes.filter((node) => node.mode === NodeMode.Gateway);
  if (gateways.length !== 1 || !gateways[0]?.enabled || gateways[0].id !== defaultNode)
    throw new Error("defaultNode must name the single enabled gateway");
  return nodes;
}

function parseRouting(raw: unknown): NodeCatalog["routing"] {
  const rules = new Fields(raw, "routing").exact(...scopes.map(({ id }) => id));
  const values = scopes.map(({ id }) => [id, routingPolicy(rules.string(id))] as const);
  return Object.fromEntries(values) as NodeCatalog["routing"];
}
const readTransport = section({
  requestTimeoutSeconds: positive,
  maxRequestBytes: positive,
  maxResponseBytes: positive,
  delegationLifetimeSeconds: positive,
  secretMinLength: positive,
  replayLimit: positive,
});

export function parseCatalog(text: string): NodeCatalog {
  const root = new Fields(parseJson(text), "node catalog").exact(
    "defaultNode",
    "identityFile",
    "routing",
    "transport",
    "nodes",
  );
  const defaultNode = root.string("defaultNode") ?? "";
  const identityFile = fileName(root.value("identityFile"), "identityFile");
  const nodes = homes(root.value("nodes"), defaultNode);
  const routing = parseRouting(root.value("routing"));
  const transport = readTransport(root.value("transport"), "transport");
  if (transport.secretMinLength < 32) throw new Error("transport.secretMinLength must be at least 32");
  return { defaultNode, identityFile, nodes, routing, transport };
}
