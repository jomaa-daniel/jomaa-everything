import { createJsonClient } from "./json-client.js";
import { assignedByAccount, grantedScopes } from "./ui/access.js";
const homes = createJsonClient();
const selectionKey = "node";

/** Only the URL boundary carries the externally selected home. */
export function nodeURL(path) {
  const current = new URL(location.href);
  if (!current.searchParams.has(selectionKey)) return path;
  const destination = new URL(path, current.origin);
  destination.searchParams.set(selectionKey, current.searchParams.get(selectionKey));
  return destination.pathname + destination.search;
}

class HomeChoices {
  constructor({ owner, nodes, routing }, scopes) {
    if (typeof owner !== "boolean") throw new Error("Invalid home access");
    this.homes = nodes.filter((node) => {
      const grants = grantedScopes(node.scopes);
      return scopes.some((scope) => grants.has(scope));
    });
    this.assigned = scopes
      .map((scope) => (owner && !Object.hasOwn(routing, scope) ? false : assignedByAccount(routing, scope)))
      .every(Boolean);
    this.owner = owner;
  }
  project(url) {
    if (this.assigned && !this.owner) {
      url.searchParams.delete(selectionKey);
      if (this.homes.length !== 1) return;
      const label = document.createElement("p");
      label.textContent = "Home: " + this.homes[0].name;
      return label;
    }
    if (!this.homes.length || (this.assigned && this.homes.length === 1)) return;
    const picker = document.createElement("select");
    picker.setAttribute("aria-label", "Home");
    for (const home of this.homes) picker.append(new Option(home.name, home.id));
    const id = url.searchParams.get(selectionKey);
    if (id === null) url.searchParams.set(selectionKey, this.homes[0].id);
    else if (this.homes.some((home) => home.id === id)) picker.value = id;
    else {
      const unavailable = new Option("Choose an available home", "", true, true);
      unavailable.disabled = true;
      picker.prepend(unavailable);
    }
    picker.onchange = () => {
      const target = new URL(location.href);
      target.searchParams.set(selectionKey, picker.value);
      location.assign(target.href);
    };
    return picker;
  }
}

export async function refreshNodePicker(scopes, { signal } = {}) {
  const mount = document.getElementById("node-picker");
  if (!mount) return;
  try {
    const model = new HomeChoices(await homes.request("/api/nodes", { signal }), scopes);
    signal?.throwIfAborted();
    const destination = new URL(location.href);
    const next = model.project(destination);
    if (destination.href !== location.href) history.replaceState(null, "", destination);
    if (!next) {
      mount.replaceChildren();
      return;
    }
    const previous = mount.firstElementChild;
    if (previous?.value !== next.value || !previous?.isEqualNode(next)) mount.replaceChildren(next);
  } catch (error) {
    signal?.throwIfAborted();
    if (!error.status) throw error;
    mount.replaceChildren();
  }
}
