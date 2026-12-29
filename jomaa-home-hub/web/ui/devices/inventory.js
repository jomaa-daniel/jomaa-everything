import { $, element, restoreFocus, action } from "../dom.js";
import { assign } from "./actions.js";
import { panels } from "./workspace.js";
import { deviceCount } from "./labels.js";
export function inventoryView({ controller, workspace, health, setBusy, update, showTab, emptyFilter }) {
  const optionValues = new WeakMap();
  const filters = Object.keys(workspace.filters).map((field) => ({ field, control: $(field + "-filter") }));
  const filtered = () => Object.values(workspace.filters).some((value) => value !== null);
  function renderFilters() {
    const choices = controller.catalog.filterChoices();
    for (const { field, control } of filters) {
      const selected = workspace.filters[field];
      const empty = control === $("group-filter") ? "No group" : "Not reported";
      const distinct = new Set(choices[field]);
      const values = [
        null,
        ...Array.from(distinct).sort((a, b) => (a === emptyFilter ? -1 : b === emptyFilter ? 1 : a.localeCompare(b))),
      ];
      if (selected !== null && !distinct.has(selected)) values.push(selected);
      const changed =
        values.length !== control.options.length ||
        values.some((item, index) => optionValues.get(control.options[index]) !== item);
      if (changed) {
        const options = values.map((value) => {
          const option = new Option(value === null ? "All" : value === emptyFilter ? empty : value);
          optionValues.set(option, value);
          return option;
        });
        control.replaceChildren(...options);
      }
      control.selectedIndex = values.indexOf(selected);
    }
    $("status-filter-field").hidden = !controller.access.health;
    const counts = controller.catalog.statusCounts();
    const status = $("device-summary");
    status.hidden = !controller.access.health || counts.size === 0;
    status.textContent = Array.from(counts, ([label, count]) => count + " " + label).join(" · ");
    $("clear-filters").hidden = !filtered();
  }

  function groupOptions(device) {
    const { groups } = controller.catalog;
    if (!groups.length) {
      const button = element("button", "+ Create a group", "quiet");
      button.onclick = () => {
        showTab(panels.groups);
        $("group-name").focus();
      };
      return [button];
    }
    return groups.map(({ id, name }) => {
      const label = element("label", undefined, "group-option");
      const input = Object.assign(element("input"), {
        type: "checkbox",
        id: device.key + ":group:" + id,
        value: id,
        checked: device.groupIds.includes(id),
        onchange: saveAssignment,
      });
      label.append(input, element("span", name));
      return label;
    });
  }
  function renderEditor() {
    const device = workspace.device;
    $("device-editor").hidden = !device;
    $("device-workspace").classList.toggle("editor-open", workspace.editorOpen && !!device);
    if (!device) {
      health.select(null);
      return;
    }
    $("selected-name").textContent = device.name;
    $("selected-source").textContent = device.profile.label;
    const { canRename } = workspace;
    const editingName = workspace.renaming?.key === device.key && canRename;
    $("selected-name").hidden = editingName;
    $("device-name").hidden = !editingName;
    $("device-name").required = editingName;
    $("edit-device-name").hidden = !canRename || editingName;
    $("edit-device-name").setAttribute("aria-expanded", String(editingName));
    $("save-device-name").hidden = !editingName;
    $("detail-refresh").hidden = !controller.access.health;
    $("device-name").value = workspace.renaming?.value ?? device.name;
    $("editor-fields").hidden = !controller.access.manage;
    $("matter-group-form").hidden = controller.access.manage;
    if (controller.access.health) health.select(device);
    $("assigned-groups").replaceChildren(...groupOptions(device));
    setBusy();
  }

  function rowStatus(device) {
    const value = device.status;
    const missing = controller.access.health ? "Checking…" : "Health access required";
    const status = element("td", value || missing, value ? "health-state " + value : "unassigned");
    const details = device.connection;
    if (details)
      status.title = [details.statusSource, "Checked " + new Date(details.checkedAt).toLocaleString(), details.reason]
        .filter(Boolean)
        .join(" · ");
    return status;
  }
  function categoryCell(device) {
    const category = device.assignedType;
    const label = element("span", undefined, "category-name");
    if (category) {
      const swatch = element("span", undefined, "type-swatch");
      swatch.style.setProperty("--type-hue", category.hue);
      label.append(swatch);
    }
    label.append(element("span", category?.name || device.reportedType));
    const cell = element("td");
    cell.append(label);
    return cell;
  }
  function deviceRow(device, index, visible) {
    const selected = device.key === workspace.selected;
    const row = element("tr", undefined, selected ? "selected" : undefined);
    const open = () => selectDevice(device.key, true);
    const button = action(undefined, "Edit " + device.name, "device-select", open);
    button.id = device.key + ":select";
    button.tabIndex = selected ? 0 : -1;
    button.setAttribute("aria-pressed", String(selected));
    button.append(element("span", device.name), element("span", device.profile.label, "device-source"));
    button.onkeydown = (event) => {
      const destinations = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: visible.length - 1 };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      selectDevice((visible[destinations[event.key]] ?? device).key);
    };
    row.onclick = (event) => {
      if (!button.contains(event.target)) open();
    };
    row.insertCell().append(button);
    const groups = element("td", device.groups.join(", ") || "—", device.groups.length ? undefined : "unassigned");
    row.append(categoryCell(device), groups, rowStatus(device));
    return row;
  }
  function render() {
    const visible = workspace.visible();
    renderFilters();
    const count = controller.catalog.devices.length;
    const matches = visible.length;
    const limited = workspace.search || filtered();
    $("device-count").textContent = count;
    $("visible-count").textContent = (limited ? matches + " of " : "") + deviceCount(count);
    const index = visible.findIndex((device) => device.key === workspace.selected);
    $("selection-position").textContent = index < 0 ? "" : index + 1 + " / " + matches;
    $("assignment-rows").replaceChildren(...visible.map(deviceRow));
    $("assignment-table-wrap").hidden = !visible.length;
    $("devices-empty").hidden = !!controller.catalog.devices.length;
    $("devices-no-match").hidden = !(controller.catalog.devices.length && !visible.length);
    $("devices-no-match").textContent = "No matching devices.";
    $("matter-unavailable").hidden = controller.catalog.matterConnected !== false;
    renderEditor();
  }

  function selectDevice(key, open = false) {
    workspace.select(key, open);
    render();
    if (open) {
      if (controller.pending || controller.stale) $("selected-name").scrollIntoView({ block: "nearest" });
      else
        (workspace.renaming?.key === key
          ? $("device-name")
          : $("edit-device-name").hidden
            ? $("selected-name")
            : $("edit-device-name")
        ).focus({ preventScroll: true });
    } else {
      restoreFocus(key + ":select");
      $(key + ":select")?.scrollIntoView({ block: "nearest" });
    }
  }

  function closeEditor() {
    workspace.close();
    renderEditor();
    health.pause();
    restoreFocus(workspace.selected + ":select");
    $(workspace.selected + ":select")?.scrollIntoView({ block: "nearest" });
  }
  async function saveAssignment() {
    const device = workspace.device;
    if (!device || controller.locked || !controller.access.manage) return;
    const groupIds = Array.from($("assigned-groups").querySelectorAll("input:checked"), (input) => input.value);
    const change = assign(device, groupIds);
    if (change) await update(change);
  }
  $("device-name").oninput = (event) => {
    if (workspace.renaming) workspace.renaming.value = event.target.value;
  };
  $("edit-device-name").onclick = () => {
    workspace.rename();
    if (!workspace.renaming) return;
    renderEditor();
    $("device-name").focus();
    $("device-name").select();
  };
  $("device-rename").onsubmit = async (event) => {
    event.preventDefault();
    const { device, renaming } = workspace;
    const name = $("device-name").value.trim();
    const change = workspace.renameChange(name);
    if (change && (await update(change, renaming))) {
      if (controller.stale) device.name = name;
      renderEditor();
      restoreFocus("edit-device-name");
    }
  };
  $("editor-back").onclick = closeEditor;
  for (const { control, field } of filters) {
    control.onchange = () => {
      const option = control.selectedOptions[0];
      if (!optionValues.has(option)) return;
      workspace.filters[field] = optionValues.get(option);
      workspace.editorOpen = false;
      render();
    };
  }
  $("clear-filters").onclick = () => {
    workspace.clearFilters();
    render();
  };
  $("device-search").oninput = (event) => {
    workspace.search = event.target.value.trim();
    workspace.editorOpen = false;
    render();
  };
  $("device-search").onkeydown = (event) => {
    if ((event.key === "ArrowDown" || event.key === "Enter") && workspace.selected) {
      event.preventDefault();
      selectDevice(workspace.selected);
    }
  };
  function escape(target) {
    if (workspace.renaming && target.closest("#device-rename") && !controller.pending) {
      workspace.finish(workspace.renaming);
      renderEditor();
      restoreFocus("edit-device-name");
    } else if (target === $("device-search") && workspace.search) {
      workspace.search = $("device-search").value = "";
      render();
    } else if (workspace.tab === panels.devices) closeEditor();
  }
  return { select: selectDevice, render, close: closeEditor, escape };
}
