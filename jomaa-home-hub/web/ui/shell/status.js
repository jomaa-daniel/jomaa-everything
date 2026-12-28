export function mountStatus() {
  let notice = document.getElementById("notice");
  const pageStatus = document.createElement("div");
  pageStatus.className = "page-status";
  if (notice && !notice.closest(".command-bar")) notice.before(pageStatus);
  else document.querySelector("body > main h1")?.after(pageStatus);
  let footer = document.querySelector(".command-bar");
  if (!footer) {
    footer = document.createElement("footer");
    footer.className = "command-bar";
    const content = document.createElement("div");
    content.className = "command-content";
    if (!notice) {
      notice = document.createElement("p");
      notice.id = "notice";
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      notice.textContent = "Ready.";
    }
    const hints = document.createElement("div");
    hints.id = "command-hints";
    hints.setAttribute("aria-label", "Keyboard commands");
    content.append(notice, hints);
    footer.append(content);
    document.body.append(footer);
  }
  const placeStatus = () => {
    const inline = getComputedStyle(document.body).getPropertyValue("--status-placement").trim() === "inline";
    const target = inline ? pageStatus : footer.querySelector(".command-content");
    if (notice.parentElement !== target) target.prepend(notice);
  };
  new ResizeObserver(placeStatus).observe(document.body);
  placeStatus();
}
