import { $, element, restoreFocus, action } from "../dom.js";
import { assign } from "./actions.js";
import { panels } from "./workspace.js";
import { deviceCount } from "./labels.js";
export function inventoryView({ controller, workspace, health, setBusy, update, showTab, emptyFilter }) {
  const filters = [
    {
      control: $("capability-filter"),
      choices: (list) => list.capability,
      get: () => workspace.filters.capability,
      empty: "Not reported",
      set: (value) => {
        workspace.filters.capability = value;
      },
    },
    {
      control: $("group-filter"),
      choices: (list) => list.group,
      get: () => workspace.filters.group,
      empty: "No group",
      set: (value) => {
        workspace.filters.group = value;
      },
    },
    {
      control: $("status-filter"),
      choices: (list) => list.status,
      get: () => workspace.filters.status,
      empty: "Not reported",
      set: (value) => {
        workspace.filters.status = value;
      },
    },
  ];
  function renderFilters() {
    const choices = controller.catalog.filterChoices();
    for (const filter of filters) {
      const { control, empty } = filter;
      const selected = filter.get();
      const distinct = new Set(filter.choices(choices));
      const values = [null, ...Array.from(distinct).sort()];
      if (selected !== null && !distinct.has(selected)) values.push(selected);
      const changed =
        values.length !== control.options.length ||
        values.some((item, index) => JSON.stringify(item) !== control.options[index].value);
      if (changed) {
        const options = values.map(
          (value) => new Option(value === null ? "All" : value === emptyFilter ? empty : value, JSON.stringify(value)),
        );
        control.replaceChildren(...options);
      }
      control.value = JSON.stringify(selected);
    }
    $("status-filter-field").hidden = !controller.access.health;
    const counts = controller.catalog.statusCounts();
    const status = $("device-summary");
    status.hidden = !controller.access.health || counts.size === 0;
    status.textContent = Array.from(counts, ([label, count]) => count + " " + label).join(" · ");
    $("clear-filters").hidden = !filters.some((filter) => filter.get() !== null);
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
    const canRename = device.profile.canRename(controller.access);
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
    const value = controller.catalog.status(device.key);
    const missing = controller.access.health ? "Checking…" : "Health access required";
    const status = element("td", value || missing, value ? "health-state " + value : "unassigned");
    const details = controller.catalog.statusDetail(device.key);
    if (details)
      status.title = [details.statusSource, "Checked " + new Date(details.checkedAt).toLocaleString(), details.reason]
        .filter(Boolean)
        .join(" · ");
    return status;
  }
  function categoryCell(device) {
    const category = controller.catalog.types.find((type) => type.id === device.typeId);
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
    renderFilters();
    const visible = workspace.visible();
    const count = controller.catalog.devices.length;
    const matches = visible.length;
    const filtered = workspace.search || filters.some((filter) => filter.get() !== null);
    $("device-count").textContent = count;
    $("visible-count").textContent = (filtered ? matches + " of " : "") + deviceCount(count);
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
    if (!device || renaming?.key !== device.key || !device.profile.canRename(controller.access)) return;
    const name = $("device-name").value.trim();
    if (await update(device.profile.rename(device, name), renaming)) {
      if (controller.stale) device.name = name;
      renderEditor();
      restoreFocus("edit-device-name");
    }
  };
  $("editor-back").onclick = closeEditor;
  for (const filter of filters) {
    filter.control.onchange = (event) => {
      filter.set(JSON.parse(event.target.value));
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
