import { $, element } from "../dom.js";

function commandBar(notice) {
  const existing = document.querySelector(".command-bar .command-content");
  if (existing) return existing;
  const footer = element("footer", undefined, "command-bar");
  const row = element("div", undefined, "command-content");
  const help = element("div");
  help.id = "command-hints";
  help.setAttribute("aria-label", "Keyboard commands");
  row.append(notice, help);
  footer.append(row);
  document.body.append(footer);
  return row;
}

export function mountStatus() {
  const inline = element("div", undefined, "page-status");
  const notice = $("notice") ?? element("p", "Ready.");
  if (!notice.id) {
    notice.id = "notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
  }
  if (notice.isConnected && !notice.closest(".command-bar")) notice.before(inline);
  else document.querySelector("body > main h1")?.after(inline);
  const bar = commandBar(notice);
  const relocate = () => {
    const placement = getComputedStyle(document.body).getPropertyValue("--status-placement");
    const destination = placement.trim() === "inline" ? inline : bar;
    if (!destination.contains(notice)) destination.prepend(notice);
  };
  const layout = new ResizeObserver(relocate);
  layout.observe(document.body);
  relocate();
}
