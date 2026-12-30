import { createJsonClient } from "./json-client.js";
import { assignedByAccount, grantedScopes } from "./ui/access.js";
const homes = createJsonClient();
const selectionKey = "node";

export function nodeURL(path) {
  const home = new URL(location.href).searchParams.get(selectionKey);
  if (home === null) return path;
  const url = new URL(path, location.origin);
  url.searchParams.set(selectionKey, home);
  return url.pathname + url.search;
}

function picker(url, nodes) {
  const selected = url.searchParams.get(selectionKey);
  const field = document.createElement("select");
  field.setAttribute("aria-label", "Home");
  const options = new Map(nodes.map((node) => [new Option(node.name, node.id), node]));
  field.append(...options.keys());
  if (selected === null) url.searchParams.set(selectionKey, nodes[0].id);
  else if (nodes.some((node) => node.id === selected)) field.value = selected;
  else field.prepend(Object.assign(new Option("Choose an available home", "", true, true), { disabled: true }));
  field.onchange = () => {
    const home = options.get(field.selectedOptions[0]);
    if (!home) return;
    const destination = new URL(location.href);
    destination.searchParams.set(selectionKey, home.id);
    location.assign(destination.href);
  };
  return field;
}

function homeControl(url, { nodes, routing, owner }, scopes) {
  if (typeof owner !== "boolean") throw new Error("Invalid home access");
  const available = nodes.filter((node) => {
    const grants = grantedScopes(node.scopes);
    return scopes.some((scope) => grants.has(scope));
  });
  const assigned = scopes
    .map((scope) => (!owner || Object.hasOwn(routing, scope)) && assignedByAccount(routing, scope))
    .every(Boolean);
  if (assigned && !owner) {
    url.searchParams.delete(selectionKey);
    if (available.length === 1)
      return Object.assign(document.createElement("p"), { textContent: "Home: " + available[0].name });
  } else if (available.length && (!assigned || available.length > 1)) return picker(url, available);
}

export async function refreshNodePicker(scopes, { signal } = {}) {
  const mount = document.getElementById("node-picker");
  if (!mount) return;
  try {
    const data = await homes.get("/api/nodes", signal);
    signal?.throwIfAborted();
    const url = new URL(location.href);
    const control = homeControl(url, data, scopes);
    if (url.href !== location.href) history.replaceState(null, "", url);
    if (!control) return mount.replaceChildren();
    const current = mount.firstElementChild;
    if (current?.value !== control.value || !current?.isEqualNode(control)) mount.replaceChildren(control);
  } catch (error) {
    signal?.throwIfAborted();
    if (!error.status) throw error;
    mount.replaceChildren();
  }
}
