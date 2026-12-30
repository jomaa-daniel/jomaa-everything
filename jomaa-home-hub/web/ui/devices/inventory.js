import { $, element, restoreFocus, action, group } from "../dom.js";
import { panels } from "./workspace.js";
import { deviceCount } from "./labels.js";

function assignments(device, { controller, workspace, showTab, update }) {
  const groups = controller.catalog.groups;
  if (!groups.length) {
    const add = element("button", "+ Create a group", "quiet");
    add.onclick = () => {
      showTab(panels.groups);
      $("group-name").focus();
    };
    return [add];
  }
  const inputs = groups.map((item) =>
    Object.assign(element("input"), {
      type: "checkbox",
      value: item.id,
      id: device.key + ":group:" + item.id,
      checked: device.groupIds.includes(item.id),
      onchange() {
        const change = workspace.assignment(
          device,
          groups.filter((_, i) => inputs[i].checked),
        );
        if (change) void update(change);
      },
    }),
  );
  return groups.map((item, index) => group("label", "group-option", inputs[index], element("span", item.name)));
}

function bindEditor(options, focusRow) {
  const { workspace, controller, health, update, setBusy } = options;
  const title = $("selected-name"),
    field = $("device-name"),
    rename = $("edit-device-name"),
    form = $("device-rename");
  function render() {
    const { device, editorOpen, canRename, renaming } = workspace;
    $("device-workspace").classList.toggle("editor-open", !!device && editorOpen);
    $("device-editor").hidden = !device;
    if (!device) return health.select(null);
    const editing = canRename && renaming?.key === device.key;
    title.textContent = device.name;
    title.hidden = editing;
    $("selected-source").textContent = device.profile.label;
    Object.assign(field, { hidden: !editing, required: editing, value: renaming?.value ?? device.name });
    rename.hidden = editing || !canRename;
    rename.setAttribute("aria-expanded", String(editing));
    $("save-device-name").hidden = !editing;
    const { manage, health: inspect } = controller.access;
    $("detail-refresh").hidden = !inspect;
    $("editor-fields").hidden = !manage;
    $("matter-group-form").hidden = manage;
    if (inspect) health.select(device);
    $("assigned-groups").replaceChildren(...assignments(device, options));
    setBusy();
  }
  function close() {
    workspace.close();
    render();
    health.pause();
    focusRow();
  }
  function finish() {
    render();
    restoreFocus(rename.id);
  }
  field.oninput = () => {
    if (workspace.renaming) workspace.renaming.value = field.value;
  };
  rename.onclick = () => {
    workspace.rename();
    if (!workspace.renaming) return;
    render();
    field.focus();
    field.select();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const { renaming, device } = workspace;
    const value = field.value.trim();
    const change = workspace.renameChange(value);
    if (!change || !(await update(change, renaming))) return;
    if (controller.stale) device.name = value;
    finish();
  };
  $("editor-back").onclick = close;
  return {
    render,
    close,
    escape(target) {
      if (!workspace.renaming || !form.contains(target) || controller.pending) return false;
      workspace.finish(workspace.renaming);
      finish();
      return true;
    },
    focus() {
      if (controller.locked) return title.scrollIntoView({ block: "nearest" });
      [field, rename, title].find((control) => !control.hidden)?.focus({ preventScroll: true });
    },
  };
}

function rowStatus({ connection, status }, access) {
  if (!status) return element("td", access.health ? "Checking…" : "Health access required", "unassigned");
  const cell = element("td", status, "health-state " + status);
  if (connection) {
    const { statusSource, checkedAt, reason } = connection;
    const checked = "Checked " + new Date(checkedAt).toLocaleString();
    cell.title = [statusSource, checked, reason].filter(Boolean).join(" · ");
  }
  return cell;
}
export function inventoryView(options) {
  const { controller, workspace, emptyFilter } = options;
  const editor = bindEditor(options, focusRow);
  const search = $("device-search");
  const filtered = () => Object.values(workspace.filters).some((value) => value !== null);
  function filter(control, read, write, empty = "Not reported") {
    let values = [];
    control.onchange = () => {
      if (control.selectedIndex < 0 || control.selectedIndex >= values.length) return;
      write(workspace.filters, values[control.selectedIndex]);
      workspace.editorOpen = false;
      render();
    };
    return (choices) => {
      const selected = read(workspace.filters);
      const distinct = new Set(read(choices));
      const next = [
        null,
        ...Array.from(distinct).sort((a, b) => (a === emptyFilter ? -1 : b === emptyFilter ? 1 : a.localeCompare(b))),
      ];
      if (selected !== null && !distinct.has(selected)) next.push(selected);
      if (next.length !== values.length || next.some((value, index) => value !== values[index])) {
        values = next;
        control.replaceChildren(
          ...values.map((value) => new Option(value === null ? "All" : value === emptyFilter ? empty : value)),
        );
      }
      control.selectedIndex = values.indexOf(selected);
    };
  }
  const filters = [
    filter(
      $("group-filter"),
      (values) => values.group,
      (values, choice) => (values.group = choice),
      "No group",
    ),
    filter(
      $("capability-filter"),
      (values) => values.capability,
      (values, choice) => (values.capability = choice),
    ),
    filter(
      $("status-filter"),
      (values) => values.status,
      (values, choice) => (values.status = choice),
    ),
  ];
  function renderFilters() {
    const choices = controller.catalog.filterChoices();
    for (const show of filters) show(choices);

    const health = controller.access.health;
    $("status-filter-field").hidden = !health;
    const counts = controller.catalog.statusCounts();
    Object.assign($("device-summary"), {
      hidden: !health || !counts.size,
      textContent: Array.from(counts, ([status, count]) => count + " " + status).join(" · "),
    });
    $("clear-filters").hidden = !filtered();
  }

  function categoryCell({ assignedType, reportedType }) {
    const label = group("span", "category-name", element("span", assignedType?.name || reportedType));
    if (assignedType) {
      const swatch = element("span", undefined, "type-swatch");
      swatch.style.setProperty("--type-hue", assignedType.hue);
      label.prepend(swatch);
    }
    return group("td", "", label);
  }
  function deviceRow(device, index, visible) {
    const { key, name, profile, groups } = device;
    const selected = key === workspace.selected;
    const open = () => select(key, true);
    const button = action(undefined, "Edit " + name, "device-select", open);
    button.id = key + ":select";
    button.tabIndex = selected ? 0 : -1;
    button.setAttribute("aria-pressed", String(selected));
    button.append(element("span", name), element("span", profile.label, "device-source"));
    button.onkeydown = (event) => {
      let target;
      if (event.key === "ArrowDown") target = visible[index + 1] ?? device;
      if (event.key === "ArrowUp") target = visible[index - 1] ?? device;
      if (event.key === "Home") target = visible[0];
      if (event.key === "End") target = visible.at(-1);
      if (!target) return;
      event.preventDefault();
      select(target.key);
    };
    const row = group(
      "tr",
      selected ? "selected" : "",
      group("td", "", button),
      categoryCell(device),
      element("td", groups.join(", ") || "—", groups.length ? "" : "unassigned"),
      rowStatus(device, controller.access),
    );
    row.onclick = (event) => {
      if (!button.contains(event.target)) open();
    };
    return row;
  }

  function render() {
    const rows = workspace.visible();
    const total = controller.catalog.devices.length;
    const position = rows.indexOf(workspace.device);
    const prefix = workspace.search || filtered() ? rows.length + " of " : "";
    $("device-count").textContent = total;
    $("visible-count").textContent = prefix + deviceCount(total);
    $("selection-position").textContent = position < 0 ? "" : position + 1 + " / " + rows.length;
    $("assignment-rows").replaceChildren(...rows.map(deviceRow));
    $("devices-empty").hidden = total !== 0;
    $("assignment-table-wrap").hidden = rows.length === 0;
    Object.assign($("devices-no-match"), { hidden: !total || !!rows.length, textContent: "No matching devices." });
    $("matter-unavailable").hidden = controller.catalog.matterConnected !== false;
    renderFilters();
    editor.render();
  }
  function focusRow() {
    const id = workspace.selected + ":select";
    restoreFocus(id);
    $(id)?.scrollIntoView({ block: "nearest" });
  }
  function select(key, open = false) {
    workspace.select(key, open);
    render();
    if (open) editor.focus();
    else focusRow();
  }
  search.oninput = () => {
    workspace.search = search.value.trim();
    workspace.editorOpen = false;
    render();
  };
  search.onkeydown = (event) => {
    if (!workspace.selected || !["ArrowDown", "Enter"].includes(event.key)) return;
    event.preventDefault();
    select(workspace.selected);
  };
  $("clear-filters").onclick = () => {
    workspace.clearFilters();
    render();
  };
  function escape(target) {
    if (editor.escape(target)) return;
    if (target === search && workspace.search) {
      search.value = "";
      search.oninput();
    } else if (workspace.tab === panels.devices) editor.close();
  }
  return { render, select, close: editor.close, escape };
}
