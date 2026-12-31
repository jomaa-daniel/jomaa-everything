import { nativeArrows } from "./hints.js";
const interactive = 'a[href], button, input, select, textarea, [tabindex="0"]';
const grouped = "[data-tui-nav], .management-list, .group-options, .dialog-actions, .swatches, #color-grid, tbody";

const dialogScope = () => document.querySelector("dialog[open]") ?? document;
const groupFor = (item) => item.closest(grouped);

function visible(item) {
  return (
    item.getClientRects().length > 0 &&
    !item.matches(":disabled,[aria-disabled=true]") &&
    !item.closest("[hidden],[inert]")
  );
}
function controls(root) {
  return [...root.querySelectorAll(interactive)].filter(visible);
}

function tabStops() {
  for (const group of document.querySelectorAll("[data-tui-nav]")) {
    if (group.closest("[data-own-arrows]")) continue;
    const items = controls(group);
    const active =
      items.find((item) => item === document.activeElement) ??
      items.find((item) => item.matches('[aria-current],[aria-selected="true"],[aria-pressed="true"]')) ??
      items[0];
    for (const item of items) item.tabIndex = active === item ? 0 : -1;
  }
}

function bookmark(target) {
  const root = groupFor(target) ?? target.closest("form, section, header") ?? document;
  const row = target.closest("[data-focus-key]");
  const index = controls(root).indexOf(target);
  const position = row ? controls(row).indexOf(target) : -1;
  let disabled = false;
  function matches(item) {
    if (row) {
      const parent = item.closest("[data-focus-key]");
      return parent?.dataset.focusKey === row.dataset.focusKey && controls(parent)[position] === item;
    }
    if (target.id) return item.id === target.id;
    return target.dataset.tab ? item.dataset.tab === target.dataset.tab : item === target;
  }
  return () => {
    disabled ||= target.matches(":disabled");
    if (document.activeElement !== document.body) return;
    if (target.isConnected && (!disabled || !visible(target))) return;
    const candidates = controls(root.isConnected ? root : dialogScope());
    const replacement = candidates.find(matches) ?? candidates[Math.min(index, candidates.length - 1)];
    replacement?.focus({ preventScroll: true });
  };
}
function reveal(target) {
  const bar = document.querySelector(".command-bar");
  if (!bar?.getClientRects().length || bar.contains(target) || getComputedStyle(bar).position !== "fixed") return;
  if (target.getBoundingClientRect().bottom > bar.getBoundingClientRect().top)
    target.scrollIntoView({ block: "center", inline: "nearest" });
}

export function focusNavigation(refreshHints) {
  let restore;
  function refresh() {
    tabStops();
    restore?.();
  }
  document.addEventListener("keydown", navigate);
  document.addEventListener("focusin", ({ target }) => {
    reveal(target);
    restore = bookmark(target);
    tabStops();
    refreshHints();
  });
  const changes = new MutationObserver((records) => {
    if (records.some(({ target }) => !target.closest?.(".command-bar"))) refresh();
  });
  changes.observe(document.body, { subtree: true, childList: true, attributeFilter: ["hidden", "disabled"] });
  return refresh;
}

function tableStep(table, target, step, vertical) {
  const here = target.closest("tr");
  const row = controls(here);
  const column = row.indexOf(target);
  if (!vertical) return row[column + step];
  for (let index = here.sectionRowIndex + step; table.rows[index]; index += step) {
    const cells = controls(table.rows[index]);
    if (cells.length) return cells[column] ?? cells.at(-1);
  }
}

function nearest(items, target, step, vertical) {
  function center(item) {
    const { left, top, width, height } = item.getBoundingClientRect();
    const x = left + width / 2,
      y = top + height / 2;
    return vertical ? [y, x] : [x, y];
  }
  const [origin, cross] = center(target);
  const ahead = [];
  for (const item of items) {
    const [along, across] = center(item);
    const distance = (along - origin) * step;
    if (distance > 1) ahead.push({ item, distance, offset: Math.abs(across - cross) });
  }
  const closest = Math.min(...ahead.map((point) => point.distance));
  return ahead
    .filter((point) => point.distance <= closest + 1)
    .sort((a, b) => a.offset - b.offset || a.distance - b.distance)[0]?.item;
}

function arrow(step, vertical) {
  return ({ root, items, target, fields }) => {
    const adjacent = () => items[items.indexOf(target) + step];
    if (fields || root.matches?.('[data-tui-nav="vertical"]') || target.matches(".group-options input[type=checkbox]"))
      return adjacent();
    if (root.matches?.("tbody")) return tableStep(root, target, step, vertical);
    const next = nearest(items, target, step, vertical);
    return next ?? (!vertical && root.matches?.('[data-tui-nav="horizontal"]') ? adjacent() : undefined);
  };
}

const verticalKeys = new Map([
  ["ArrowUp", arrow(-1, true)],
  ["ArrowDown", arrow(1, true)],
]);
const keys = new Map([
  ...verticalKeys,
  ["ArrowLeft", arrow(-1, false)],
  ["ArrowRight", arrow(1, false)],
  ["Home", ({ items }) => items[0]],
  ["End", ({ items }) => items.at(-1)],
]);
function navigate(event) {
  const { target, key, altKey: fields } = event;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || !(target instanceof Element))
    return;
  const move = (fields ? verticalKeys : keys).get(key);
  if (!move || (!fields && (target.matches(nativeArrows) || target.closest("[data-own-arrows]")))) return;
  const scope = fields
    ? target.closest("dialog[open], form, section")
    : (groupFor(target) ?? target.closest("form, section, header, nav"));
  const root = scope ?? dialogScope();
  const items = controls(root);
  if (!items.includes(target)) return;
  event.preventDefault();
  move({ root, items, target, fields })?.focus();
}
