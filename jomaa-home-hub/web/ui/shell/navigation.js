import { $, element } from "../dom.js";

function pageLinks() {
  const page = new URL(location.href);
  const home = page.searchParams.get("node");
  const link = (href, text) => {
    const item = element("a", text);
    item.href = home === null ? href : href + "?node=" + encodeURIComponent(home);
    if (href === page.pathname.replace(/\/$/, "")) item.setAttribute("aria-current", "page");
    return item;
  };
  return [
    link("/home", "Home"),
    link("/manage", "Devices"),
    link("/debug", "Pico Debug"),
    link("/lights", "Lights"),
    link("/cameras", "Cameras"),
    link("/accounts", "Accounts"),
    link("/secrets", "Secrets"),
  ];
}

export function mountMenu(prepareGroups) {
  const root = document.querySelector('body > header:not([data-hub-nav="off"])');
  if (!root) return;
  const list = element("nav", undefined, "hub-nav");
  list.id = "hub-nav";
  list.dataset.tuiNav = "horizontal";
  list.setAttribute("aria-label", "Hub pages");
  list.append(...pageLinks());
  const control = element("button", "Menu", "hub-menu");
  control.type = "button";
  control.setAttribute("aria-controls", list.id);
  control.setAttribute("aria-expanded", "false");
  root.insertBefore(list, $("logout"));
  list.before(control);
  function expand(value) {
    control.setAttribute("aria-expanded", String(value));
    list.classList.toggle("is-open", value);
    prepareGroups();
  }
  control.onclick = () => expand(!list.classList.contains("is-open"));
  list.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    expand(false);
    control.focus();
  };
}
