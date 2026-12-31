import { $, element } from "../dom.js";
import { pagePath } from "./links.js";

const pages = [
  ["/home", "Home"],
  ["/manage", "Devices"],
  ["/debug", "Pico Debug"],
  ["/lights", "Lights"],
  ["/cameras", "Cameras"],
  ["/accounts", "Accounts"],
  ["/secrets", "Secrets"],
];

export function mountMenu(prepareGroups) {
  const header = document.querySelector('body > header:not([data-hub-nav="off"])');
  if (!header) return;
  const nav = element("nav", undefined, "hub-nav");
  nav.id = "hub-nav";
  nav.dataset.tuiNav = "horizontal";
  nav.setAttribute("aria-label", "Hub pages");
  const node = new URL(location.href).searchParams.get("node");
  for (const [path, label] of pages) {
    const link = element("a", label);
    link.href = node === null ? path : path + "?node=" + encodeURIComponent(node);
    if (path === pagePath(location)) link.setAttribute("aria-current", "page");
    nav.append(link);
  }
  const menu = element("button", "Menu", "hub-menu");
  menu.type = "button";
  menu.setAttribute("aria-controls", nav.id);
  menu.setAttribute("aria-expanded", "false");
  header.insertBefore(nav, $("logout"));
  nav.before(menu);
  function expand(open) {
    menu.setAttribute("aria-expanded", String(open));
    nav.classList.toggle("is-open", open);
    prepareGroups();
  }
  menu.onclick = () => expand(!nav.classList.contains("is-open"));
  nav.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    expand(false);
    menu.focus();
  };
}
