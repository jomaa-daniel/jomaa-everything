import { $, element, restoreFocus } from "../dom.js";
import { assign } from "./actions.js";
import { panels } from "./workspace.js";
import { plural } from "./labels.js";
export function inventoryView({ controller, workspace, health, setBusy, update, showTab, emptyFilter }) {
  function renderFilters() {
    const inventoryFilters = workspace.filters;

    const choices = controller.catalog.filterChoices();
    for (const key of Object.keys(inventoryFilters)) {
      const select = $(key + "-filter");
      const values = [null, ...[...new Set(choices[key])].sort()];
      if (!values.includes(inventoryFilters[key])) values.push(inventoryFilters[key]);
      const serialized = JSON.stringify(values);
      if (select.dataset.choices !== serialized) {
        select.replaceChildren();
        for (const value of values) {
          const option = element(
            "option",
            value === null ? "All" : value === emptyFilter ? (key === "group" ? "No group" : "Not reported") : value,
          );
          option.value = JSON.stringify(value);
          select.append(option);
        }
        select.dataset.choices = serialized;
      }
      select.value = JSON.stringify(inventoryFilters[key]);
    }
    $("status-filter-field").hidden = !controller.access.health;
    $("clear-filters").hidden = Object.values(inventoryFilters).every((value) => value === null);
    const counts = controller.catalog.statusCounts();
    $("device-summary").hidden = !controller.access.health || !counts.size;
    $("device-summary").textContent = [...counts].map(([state, count]) => `${count} ${state}`).join(" · ");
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
    const groups = $("assigned-groups");
    groups.replaceChildren();
    for (const group of controller.catalog.groups) {
      const label = element("label", undefined, "group-option");
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.id = device.key + ":group:" + group.id;
      checkbox.value = group.id;
      checkbox.checked = device.groupIds.includes(group.id);
      checkbox.addEventListener("change", saveAssignment);
      label.append(checkbox, element("span", group.name));
      groups.append(label);
    }
    if (!controller.catalog.groups.length) {
      const create = element("button", "+ Create a group", "quiet");
      create.addEventListener("click", () => {
        showTab(panels.groups);
        $("group-name").focus();
      });
      groups.append(create);
    }
    setBusy();
  }

  function render() {
    renderFilters();
    const visible = workspace.visible();
    const { selected: selectedKey, search: searchQuery, filters: inventoryFilters } = workspace;
    $("device-count").textContent = controller.catalog.devices.length;
    $("visible-count").textContent =
      searchQuery || Object.values(inventoryFilters).some((value) => value !== null)
        ? `${visible.length} of ${plural(controller.catalog.devices.length, "device")}`
        : plural(controller.catalog.devices.length, "device");
    $("selection-position").textContent = selectedKey
      ? `${visible.findIndex((device) => device.key === selectedKey) + 1} / ${visible.length}`
      : "";
    const rows = $("assignment-rows");
    rows.replaceChildren();
    for (const device of visible) {
      const row = element("tr");
      row.classList.toggle("selected", device.key === selectedKey);
      const name = element("td");
      const select = element("button", undefined, "device-select");
      select.id = device.key + ":select";
      select.tabIndex = device.key === selectedKey ? 0 : -1;
      select.setAttribute("aria-pressed", String(device.key === selectedKey));
      select.setAttribute("aria-label", `Edit ${device.name}`);
      select.append(element("span", device.name), element("span", device.profile.label, "device-source"));
      select.addEventListener("click", () => selectDevice(device.key, true));
      select.addEventListener("keydown", (event) => {
        const index = visible.findIndex((entry) => entry.key === device.key);
        let next = index;
        if (event.key === "ArrowDown") next = Math.min(index + 1, visible.length - 1);
        else if (event.key === "ArrowUp") next = Math.max(index - 1, 0);
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = visible.length - 1;
        else return;
        event.preventDefault();
        selectDevice(visible[next].key);
      });
      row.addEventListener("click", (event) => {
        if (!event.target.closest("button")) selectDevice(device.key, true);
      });
      name.append(select);
      const category = element("td");
      const assigned = controller.catalog.types.find((type) => type.id === device.typeId);
      const categoryName = element("span", undefined, "category-name");
      if (assigned) {
        const swatch = element("span", undefined, "type-swatch");
        swatch.style.setProperty("--type-hue", assigned.hue);
        categoryName.append(swatch);
      }
      categoryName.append(element("span", assigned?.name || device.reportedType));
      category.append(categoryName);
      const groups = device.groups;
      row.append(name, category, element("td", groups.join(", ") || "—", groups.length ? undefined : "unassigned"));
      const state = controller.catalog.status(device.key);
      const stateCell = element(
        "td",
        state || (controller.access.health ? "Checking…" : "Health access required"),
        state ? "health-state " + state : "unassigned",
      );
      const details = controller.catalog.statusDetail(device.key);
      if (details)
        stateCell.title = `${details.statusSource} · Checked ${new Date(details.checkedAt).toLocaleString()}${details.reason ? " · " + details.reason : ""}`;
      row.append(stateCell);
      rows.append(row);
    }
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
  for (const key of Object.keys(workspace.filters)) {
    $(key + "-filter").onchange = (event) => {
      workspace.filters[key] = JSON.parse(event.target.value);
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
