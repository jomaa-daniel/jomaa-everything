/** Applies the page's selected installation to an API request. */
export function nodeURL(path) {
  const selected = new URL(location.href).searchParams.get("node");
  if (selected === null) return path;
  const url = new URL(path, location.origin);
  url.searchParams.set("node", selected);
  return url.pathname + url.search;
}

/**
 * Shows the installation serving the page's capabilities. Accounts whose
 * capabilities are assigned see the assigned home's name; the owner chooses
 * among several homes, and request-routed capabilities offer every granted
 * home. Selection reloads the page.
 */
export async function refreshNodePicker(scopes, { signal } = {}) {
  const container = document.getElementById("node-picker");
  if (!container) return;
  const response = await fetch("/api/nodes", { credentials: "same-origin", cache: "no-store", signal });
  signal?.throwIfAborted();
  if (!response.ok) {
    container.replaceChildren();
    return;
  }
  const { owner, nodes, routing } = await response.json();
  signal?.throwIfAborted();
  const available = nodes.filter((node) => scopes.some((scope) => node.scopes.includes(scope)));
  const assigned = scopes.every((scope) => routing[scope] === "account");
  const url = new URL(location.href);
  const selected = url.searchParams.get("node");
  if (assigned && !owner) {
    if (selected !== null) {
      url.searchParams.delete("node");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    if (available.length !== 1) {
      container.replaceChildren();
      return;
    }
    const home = document.createElement("p");
    home.textContent = `Home: ${available[0].name}`;
    container.replaceChildren(home);
    return;
  }
  if (available.length === 0 || (assigned && available.length < 2)) {
    container.replaceChildren();
    return;
  }
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Home");
  for (const node of available) {
    const option = document.createElement("option");
    option.value = node.id;
    option.textContent = node.name;
    select.append(option);
  }
  if (selected !== null && !available.some((node) => node.id === selected)) {
    const unavailable = document.createElement("option");
    unavailable.value = "";
    unavailable.textContent = "Choose an available home";
    unavailable.disabled = true;
    unavailable.selected = true;
    select.prepend(unavailable);
  } else if (selected !== null) select.value = selected;
  else {
    url.searchParams.set("node", available[0].id);
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  select.addEventListener("change", () => {
    const next = new URL(location.href);
    next.searchParams.set("node", select.value);
    location.assign(next.pathname + next.search + next.hash);
  });
  const previous = container.firstElementChild;
  if (previous?.value !== select.value || !previous.isEqualNode(select)) container.replaceChildren(select);
}
