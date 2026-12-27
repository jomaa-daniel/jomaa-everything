import { nativeArrows } from "./hints.js";
const interactive = 'a[href], button, input, select, textarea, [tabindex="0"]';
function visible(element) {
  return (
    !element.matches(":disabled, [aria-disabled='true']") &&
    !element.closest("[hidden], [inert]") &&
    element.getClientRects().length > 0
  );
}
function controls(root) {
  return [...root.querySelectorAll(interactive)].filter(visible);
}
function dialogScope() {
  return document.querySelector("dialog[open]") || document;
}
function groupFor(target) {
  return target.closest(
    "[data-tui-nav], .management-list, .group-options, .dialog-actions, .swatches, #color-grid, tbody",
  );
}
function identity(element) {
  const record = element.closest("[data-focus-key]");
  if (record) {
    const slot = controls(record).indexOf(element);
    return (candidate) => {
      const replacement = candidate.closest("[data-focus-key]");
      return (
        replacement &&
        replacement.dataset.focusKey === record.dataset.focusKey &&
        controls(replacement).indexOf(candidate) === slot
      );
    };
  }
  if (element.id) return (candidate) => candidate.id === element.id;
  if (element.dataset.tab) return (candidate) => candidate.dataset.tab === element.dataset.tab;
  return (candidate) => candidate === element;
}

export function focusNavigation(refreshHints) {
  let previous;
  function refresh() {
    if (previous?.element.matches(":disabled")) previous.pending = true;
    for (const group of document.querySelectorAll("[data-tui-nav]:not([data-own-arrows])")) {
      if (group.closest("[data-own-arrows]")) continue;
      const items = controls(group);
      const chosen = items.includes(document.activeElement)
        ? document.activeElement
        : (items.find((item) => item.matches('[aria-current],[aria-selected="true"],[aria-pressed="true"]')) ??
          items[0]);
      for (const item of items) item.tabIndex = item === chosen ? 0 : -1;
    }
    if (
      !previous ||
      document.activeElement !== document.body ||
      (previous.element.isConnected && !(previous.pending && visible(previous.element)))
    )
      return;
    const root = previous.root.isConnected ? previous.root : dialogScope();
    const items = controls(root);
    (items.find(previous.matches) ?? items[Math.min(items.length - 1, previous.index)])?.focus({ preventScroll: true });
  }
  function remember({ target }) {
    const bar = document.querySelector(".command-bar");
    if (
      bar?.getClientRects().length &&
      getComputedStyle(bar).position === "fixed" &&
      !bar.contains(target) &&
      target.getBoundingClientRect().bottom > bar.getBoundingClientRect().top
    )
      target.scrollIntoView({ block: "center", inline: "nearest" });
    const root = groupFor(target) || target.closest("form, section, header") || document;
    previous = {
      root,
      element: target,
      matches: identity(target),
      index: controls(root).indexOf(target),
      pending: false,
    };
    refresh();
    refreshHints();
  }
  document.addEventListener("keydown", (event) => navigate(event, refresh));
  document.addEventListener("focusin", remember);
  const observer = new MutationObserver((records) => {
    if (!records.every((record) => record.target.closest?.(".command-bar"))) refresh();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "disabled"],
  });
  return refresh;
}
export function navigate(event, prepareGroups) {
  if (
    event.defaultPrevented ||
    !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const target = event.target;
  if (event.altKey && !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  if (!event.altKey && (target.matches(nativeArrows) || target.closest("[data-own-arrows]"))) return;
  const scope = dialogScope();
  let group = event.altKey ? target.closest("dialog[open], form, section") || scope : groupFor(target);
  if (!group) group = target.closest("form, section, header, nav") || scope;
  let items = controls(group);
  if (!items.includes(target)) return;
  let next;
  const index = items.indexOf(target);
  if (event.key === "Home") next = items[0];
  else if (event.key === "End") next = items.at(-1);
  else if (
    event.altKey ||
    group.dataset?.tuiNav === "vertical" ||
    (target.type === "checkbox" && group.matches(".group-options"))
  ) {
    const offset = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1;
    next = items[Math.max(0, Math.min(items.length - 1, index + offset))];
  } else if (group.tagName === "TBODY") {
    const rows = [...group.rows];
    const row = target.closest("tr");
    const rowItems = controls(row);
    const column = rowItems.indexOf(target);
    if (event.key === "ArrowLeft" || event.key === "ArrowRight")
      next = rowItems[Math.max(0, Math.min(rowItems.length - 1, column + (event.key === "ArrowRight" ? 1 : -1)))];
    else {
      const offset = event.key === "ArrowDown" ? 1 : -1;
      for (let i = rows.indexOf(row) + offset; i >= 0 && i < rows.length; i += offset) {
        const options = controls(rows[i]);
        if (options.length) {
          next = options[Math.min(column, options.length - 1)];
          break;
        }
      }
    }
  } else {
    const start = target.getBoundingClientRect();
    const x = start.x + start.width / 2,
      y = start.y + start.height / 2;
    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    const direction = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
    const candidates = items
      .filter((item) => item !== target)
      .map((item) => {
        const rect = item.getBoundingClientRect();
        const dx = rect.x + rect.width / 2 - x,
          dy = rect.y + rect.height / 2 - y;
        return { item, primary: vertical ? dy : dx, secondary: vertical ? dx : dy };
      })
      .filter((item) => item.primary * direction > 1)
      .sort((a, b) => Math.abs(a.primary) - Math.abs(b.primary) || Math.abs(a.secondary) - Math.abs(b.secondary));
    const closest = candidates[0];
    if (closest)
      next = candidates
        .filter((item) => Math.abs(item.primary) <= Math.abs(closest.primary) + 1)
        .sort((a, b) => Math.abs(a.secondary) - Math.abs(b.secondary))[0].item;
    if (!next && group.dataset?.tuiNav === "horizontal" && !vertical)
      next = items[Math.max(0, Math.min(items.length - 1, index + direction))];
  }
  event.preventDefault();
  if (next) {
    next.focus();
    prepareGroups();
  }
}
