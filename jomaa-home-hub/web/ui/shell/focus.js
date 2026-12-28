import { nativeArrows } from "./hints.js";
const interactive = 'a[href], button, input, select, textarea, [tabindex="0"]';
const grouped = "[data-tui-nav], .management-list, .group-options, .dialog-actions, .swatches, #color-grid, tbody";
function visible(el) {
  if (el.closest("[hidden],[inert]") || el.matches(":disabled,[aria-disabled=true]")) return false;
  return Boolean(el.getClientRects().length);
}
const controls = (container) => Array.from(container.querySelectorAll(interactive)).filter(visible);
const dialogScope = () => document.querySelector("dialog[open]") ?? document;
const groupFor = (control) => control.closest(grouped);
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
const alongX = (element) => {
  const rect = element.getBoundingClientRect();
  return [rect.left + rect.width / 2, rect.top + rect.height / 2];
};
const alongY = (element) => {
  const [x, y] = alongX(element);
  return [y, x];
};
const keys = new Map([
  ["ArrowLeft", { coordinate: alongX, step: -1 }],
  ["ArrowRight", { coordinate: alongX, step: 1 }],
  ["ArrowUp", { coordinate: alongY, step: -1 }],
  ["ArrowDown", { coordinate: alongY, step: 1 }],
  ["Home", { edge: 0 }],
  ["End", { edge: -1 }],
]);

function adjacent(items, target, step) {
  return items[items.indexOf(target) + step] ?? target;
}

function tableNeighbor(table, target, { step, coordinate }) {
  const current = target.closest("tr");
  const actions = controls(current);
  if (coordinate === alongX) return adjacent(actions, target, step);
  const column = actions.indexOf(target);
  const rows = Array.from(table.rows);
  const follow = step > 0 ? rows.slice(rows.indexOf(current) + 1) : rows.slice(0, rows.indexOf(current)).reverse();
  for (const row of follow) {
    const available = controls(row);
    if (available.length) return available[column] ?? available.at(-1);
  }
}

function neighbor(items, target, { step, coordinate }) {
  const [origin, cross] = coordinate(target);
  let nearest = Infinity;
  const choices = [];
  for (const control of items) {
    if (control === target) continue;
    const [primary, secondary] = coordinate(control);
    const distance = (primary - origin) * step;
    if (distance <= 1 || distance > nearest + 1) continue;
    nearest = Math.min(nearest, distance);
    choices.push({ control, distance, offset: Math.abs(secondary - cross) });
  }
  let best;
  for (const item of choices) {
    if (item.distance > nearest + 1) continue;
    if (!best || item.offset < best.offset || (item.offset === best.offset && item.distance < best.distance))
      best = item;
  }
  return best?.control;
}

function destination(target, move, fields) {
  const scope = fields
    ? target.closest("dialog[open], form, section")
    : (groupFor(target) ?? target.closest("form, section, header, nav"));
  const root = scope ?? dialogScope();
  const items = controls(root);
  if (!items.includes(target)) return null;
  if (move.edge !== undefined) return items.at(move.edge);
  const linear =
    fields || root.dataset?.tuiNav === "vertical" || (target.type === "checkbox" && root.matches?.(".group-options"));
  if (linear) return adjacent(items, target, move.step);
  if (root.matches?.("tbody")) return tableNeighbor(root, target, move);
  const next = neighbor(items, target, move);
  if (!next && move.coordinate === alongX && root.dataset?.tuiNav === "horizontal")
    return adjacent(items, target, move.step);
  return next;
}

function navigate(event, prepareGroups) {
  const { key, target, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (event.defaultPrevented || ctrlKey || metaKey || shiftKey) return;
  const move = keys.get(key);
  if (!move || !(target instanceof Element)) return;
  if (altKey ? move.coordinate !== alongY : target.matches(nativeArrows) || target.closest("[data-own-arrows]")) return;
  const next = destination(target, move, altKey);
  if (next === null) return;
  event.preventDefault();
  if (next) {
    next.focus();
    prepareGroups();
  }
}
