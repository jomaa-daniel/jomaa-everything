import { $, element, group, labeled } from "../dom.js";

function createBar() {
  const hints = labeled("div", "Keyboard commands", { id: "command-hints" });
  const bar = group("div", "command-content", hints);
  document.body.append(group("footer", "command-bar", bar));
  return bar;
}

export function mountStatus() {
  const notice = $("notice") ?? element("p", "Ready.");
  if (!notice.id) {
    notice.id = "notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
  }
  const inline = element("div", undefined, "page-status");
  if (notice.isConnected && !notice.closest(".command-bar")) notice.before(inline);
  else document.querySelector("body > main h1")?.after(inline);
  const bar = document.querySelector(".command-bar .command-content") ?? createBar();
  function place() {
    const placement = getComputedStyle(document.body).getPropertyValue("--status-placement").trim();
    const destination = placement === "inline" ? inline : bar;
    if (!destination.contains(notice)) destination.prepend(notice);
  }
  place();
  new ResizeObserver(place).observe(document.body);
}
