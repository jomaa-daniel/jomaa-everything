export function mountMenu(prepareGroups) {
  const header = document.querySelector("body > header");
  if (header && header.dataset.hubNav !== "off") {
    const nav = document.createElement("nav");
    nav.id = "hub-nav";
    nav.className = "hub-nav";
    nav.setAttribute("aria-label", "Hub pages");
    nav.dataset.tuiNav = "horizontal";
    for (const [href, label] of [
      ["/home", "Home"],
      ["/manage", "Devices"],
      ["/debug", "Pico Debug"],
      ["/lights", "Lights"],
      ["/cameras", "Cameras"],
      ["/accounts", "Accounts"],
      ["/secrets", "Secrets"],
    ]) {
      const link = document.createElement("a");
      const selectedNode = new URL(location.href).searchParams.get("node");
      link.href = selectedNode === null ? href : `${href}?node=${encodeURIComponent(selectedNode)}`;
      link.textContent = label;
      if (location.pathname.replace(/\/$/, "") === href) link.setAttribute("aria-current", "page");
      nav.append(link);
    }
    header.insertBefore(nav, document.getElementById("logout"));
    const menu = document.createElement("button");
    menu.type = "button";
    menu.className = "hub-menu";
    menu.textContent = "Menu";
    menu.setAttribute("aria-controls", nav.id);
    menu.setAttribute("aria-expanded", "false");
    header.insertBefore(menu, nav);
    let expanded = false;
    const showMenu = (open) => {
      expanded = open;
      nav.classList.toggle("is-open", open);
      menu.setAttribute("aria-expanded", String(open));
      prepareGroups();
    };
    menu.addEventListener("click", () => showMenu(!expanded));
    nav.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      showMenu(false);
      menu.focus();
    });
  }
}
