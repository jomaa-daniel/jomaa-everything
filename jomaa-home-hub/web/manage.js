import { nodeURL, refreshNodePicker } from "/home/nodes.js";
import { sessionEndEvent, updateUIHints } from "/home/ui.js";
import { loadHealth, resetHealth, closeHealth, selectHealth } from "/manage/health.js";
import { PicoPanel } from "/manage/picos.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { DeviceCatalog, emptyFilter, emptyFilters } from "/manage/device-catalog.js";
import { ManageController } from "/manage/controller.js";

const $ = (id) => document.getElementById(id);
const picoPanel = new PicoPanel(endSession);
const tabs = ["devices", "types", "groups", "imaging"];
const requestedTab = () => (tabs.includes(location.hash.slice(1)) ? location.hash.slice(1) : "devices");
const sourceLabels = { matter: "Matter", govee: "Govee", health: "Health reporter" };
const managePath = "/api/manage";
const client = createJsonClient({ route: nodeURL });
const controller = new ManageController({
  operations: new RequestScope(),
  createCatalog: () => new DeviceCatalog(),
  gateway: {
    prepare: (signal) => refreshNodePicker(["manage", "devices"], { signal }),
    session: (signal) => client.request("/api/session", { signal }),
    catalog: (signal) => client.request(managePath, { signal }),
    save: ({ path, method, body }, signal) => client.request(path, { method, body, signal }),
    authenticate: (action, body, signal) => client.request(`/api/${action}`, { method: "POST", body, signal }),
  },
});
let activeTab = requestedTab();
let searchQuery = "";
let selectedKey = null;
let renamingKey = null;
let editorOpen = false;
let editingKey = null;
const drafts = new Map();
const deviceDrafts = new Map();
let inventoryFilters = emptyFilters();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(text, state = "") {
  $("notice").textContent = text;
  $("notice").className = state;
}

function updateCommands() {
  if (document.activeElement.closest("#pico-panel")) {
    updateUIHints();
    return;
  }
  if (activeTab === "imaging") {
    updateUIHints();
    return;
  }
  const target = document.activeElement;
  let commands;
  if (target.closest(".tabs")) {
    commands = [
      ["←→", "Tabs"],
      ["Tab", "Panel"],
      ["/", "Search"],
    ];
    if (activeTab === "devices" && selectedKey) commands.splice(1, 0, ["↓", "Devices"]);
  } else if (target === $("device-search")) {
    commands = [
      ["↓", "Select"],
      ["Esc", searchQuery ? "Clear search" : "Devices"],
      ["Tab", "Next"],
    ];
  } else if (target.closest("#inventory-filters")) {
    commands = [
      ["↑↓", "Filter"],
      ["Tab", "Next"],
    ];
  } else if (target.closest("#device-editor")) {
    commands =
      target.type === "checkbox"
        ? [["Space", "Toggle group"]]
        : target.matches("input") || target === $("save-device-name")
          ? [["Enter", "Save"]]
          : target === $("edit-device-name")
            ? [["Enter", "Rename"]]
            : [["Enter", "Activate"]];
    commands.push(
      ["Tab", "Next"],
      ["Esc", renamingKey === selectedKey && target.closest("#device-rename") ? "Cancel" : "Devices"],
    );
  } else if (target.closest(".editing")) {
    commands = [
      ["Enter", target.tagName === "INPUT" ? "Save" : "Activate"],
      ["Esc", "Cancel"],
      ["Tab", "Actions"],
    ];
  } else if (target.closest(".create-form")) {
    commands = [
      ["Enter", activeTab === "types" ? "Add type" : "Add group"],
      ["Tab", "Next"],
    ];
  } else if (activeTab === "devices") {
    commands = [
      ["↑↓", "Select"],
      ["Enter", "Details"],
      ["Tab", "Details"],
      ["/", "Search"],
    ];
  } else {
    commands = [
      ["Enter", "Activate"],
      ["Tab", "Next"],
      ["/", "Devices"],
    ];
  }
  const hints = $("command-hints");
  hints.replaceChildren();
  for (const [key, label] of commands) {
    const command = element("span", undefined, "key-command");
    command.append(element("kbd", key), element("span", label));
    hints.append(command);
  }
}

function signedIn(value) {
  picoPanel.session(value && controller.access.health);
  $("page-loading").hidden = true;
  $("login-section").hidden = value;
  for (const id of ["management", "logout", "refresh", "command-hints", "node-picker"]) $(id).hidden = !value;
  if (!value) {
    resetHealth();
    controller.reset();
    drafts.clear();
    deviceDrafts.clear();
    renamingKey = null;
    inventoryFilters = emptyFilters();
    editingKey = selectedKey = null;
    editorOpen = false;
    searchQuery = "";
    $("device-search").value = "";
    showTab(requestedTab());
  }
}

function endSession() {
  signedIn(false);
  notice("Session ended. Sign in to continue.", "error");
}

function error(reason, login = false) {
  if (reason.status === 401 || reason.status === 403) {
    endSession();
    if (!login && !reason.missingAccess) return;
  }
  notice(reason.message || "Request failed", "error");
}

function setBusy() {
  $("editor-fields").disabled = controller.pending || controller.stale;
  $("device-name").disabled = controller.pending || controller.stale;
  $("save-device-name").disabled = controller.pending || controller.stale;
  $("edit-device-name").disabled = controller.pending || controller.stale;
  $("detail-refresh").disabled = controller.pending;
  $("refresh").disabled = controller.pending;
  for (const container of ["type-create", "group-create", "type-list", "group-list"]) {
    for (const control of $(container).querySelectorAll("input, button"))
      control.disabled = controller.pending || controller.stale;
  }
  updateCommands();
}

function restoreFocus(id) {
  const control = id && $(id);
  if (control && !control.closest("[hidden]") && !control.disabled) control.focus({ preventScroll: true });
}

async function load(refreshHistory = false) {
  const focused = document.activeElement?.id;
  if ($("management").hidden) {
    $("page-loading").hidden = false;
    $("login-section").hidden = true;
  }
  let loaded;
  try {
    loaded = await controller.load(async (operation) => {
      for (const tab of tabs)
        $(tab + "-tab").hidden =
          tab === "devices" ? false : tab === "imaging" ? !controller.access.health : !controller.access.manage;
      try {
        if (controller.access.health) await loadHealth(refreshHistory, operation.signal);
        else resetHealth();
      } finally {
        if (operation.isCurrent()) {
          signedIn(true);
          render();
          showTab($(activeTab + "-tab").hidden ? "devices" : activeTab);
          restoreFocus(focused);
        }
      }
    });
  } catch (reason) {
    if ($("management").hidden) signedIn(false);
    throw reason;
  }
  if (loaded) setBusy();
  return loaded;
}

async function update(data, path = managePath, method = "POST") {
  if (controller.pending || controller.stale) return false;
  const focused = document.activeElement?.id;
  try {
    const result = await controller.save(
      { body: data, path, method },
      {
        reload: load,
        onStart() {
          setBusy();
          notice("Saving…");
        },
        onWrite() {
          if (data.action?.endsWith(".rename") || data.action?.endsWith(".delete")) {
            drafts.delete(editingKey);
            editingKey = null;
          }
        },
      },
    );
    if (!result) return false;
    if (result.refreshError)
      error(
        new Error(`Changes saved, but refresh failed. Refresh to continue editing. ${result.refreshError.message}`),
      );
    else notice("Changes saved.", "success");
    return true;
  } catch (reason) {
    error(reason);
    if (!$("management").hidden) renderDevices();
    return false;
  } finally {
    if (!$("management").hidden) {
      setBusy();
      const renamed = data.id && data.action && `${data.action.split(".")[0]}:${data.id}:rename`;
      if (document.activeElement === document.body || document.activeElement?.id === focused) {
        restoreFocus($(focused) ? focused : renamed || `${selectedKey}:select`);
      }
    }
  }
}

function plural(count, singular) {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

function showTab(tab, focus = false) {
  if (tab !== "devices") closeHealth();
  activeTab = tab;
  if (!$("management").hidden) history.replaceState(null, "", "#" + tab);
  for (const name of tabs) {
    const button = $(name + "-tab");
    button.setAttribute("aria-selected", String(name === tab));
    button.tabIndex = name === tab ? 0 : -1;
    $(name + "-panel").hidden = name !== tab;
  }
  updateCommands();
  if (focus) $(tab + "-tab").focus();
  if (tab === "devices" && controller.access.health && !$("management").hidden) selectHealth(selectedKey);
}

function renderList(kind, values) {
  const list = $(kind + "-list");
  list.replaceChildren();
  for (const item of values) {
    const key = `${kind}:${item.id}`;
    const usedBy = controller.catalog.devices.filter((device) =>
      kind === "type" ? device.typeId === item.id : device.groupIds.includes(item.id),
    ).length;
    const row = element("li");
    const actions = element("div", undefined, "row-actions");
    if (kind === "type") {
      const swatch = element("span", undefined, "type-swatch");
      swatch.style.setProperty("--type-hue", item.hue);
      row.append(swatch);
    }
    if (editingKey === key) {
      row.classList.add("editing");
      const input = element("input");
      input.id = key + ":name";
      input.value = drafts.get(key) ?? item.name;
      input.maxLength = 80;
      input.setAttribute("aria-label", `Rename ${kind} ${item.name}`);
      input.addEventListener("input", () => drafts.set(key, input.value));
      const save = element("button", "Save", "primary");
      save.id = key + ":save";
      save.setAttribute("aria-label", `Save ${kind} ${item.name}`);
      save.addEventListener("click", () => update({ action: kind + ".rename", id: item.id, name: input.value }));
      const cancel = element("button", "Cancel", "quiet");
      cancel.id = key + ":cancel";
      cancel.addEventListener("click", cancelRename);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save.click();
        }
      });
      row.append(input);
      actions.append(save, cancel);
    } else {
      row.append(element("span", item.name, "item-name"), element("span", plural(usedBy, "device"), "item-meta"));
      const rename = element("button", "Rename", "quiet");
      rename.id = key + ":rename";
      rename.setAttribute("aria-label", `Rename ${kind} ${item.name}`);
      rename.addEventListener("click", () => {
        drafts.delete(editingKey);
        editingKey = key;
        renderList(kind, values);
        setBusy();
        $(key + ":name").focus();
        $(key + ":name").select();
      });
      const remove = element("button", "Delete", "quiet danger");
      remove.id = key + ":delete";
      remove.setAttribute("aria-label", `Delete ${kind} ${item.name}`);
      remove.addEventListener("click", () => {
        const consequence =
          kind === "group"
            ? "The room will be removed from Lights and parent groups. Devices will lose this group assignment."
            : "Devices will lose this type assignment and use their hardware type.";
        if (confirm(`Delete ${item.name}? ${consequence}`)) update({ action: kind + ".delete", id: item.id });
      });
      actions.append(rename, remove);
    }
    row.append(actions);
    list.append(row);
  }
  $(kind + "s-empty").hidden = values.length > 0;
}

function cancelRename() {
  if (controller.pending || !editingKey) return;
  const key = editingKey;
  drafts.delete(key);
  editingKey = null;
  render();
  restoreFocus(key + ":rename");
}

function renderFilters() {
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

function selectDevice(key, open = false) {
  if (key !== selectedKey) {
    deviceDrafts.delete(renamingKey);
    renamingKey = null;
  }
  selectedKey = key;
  editorOpen = open;
  renderDevices();
  if (open) {
    if (controller.pending || controller.stale) $("selected-name").scrollIntoView({ block: "nearest" });
    else
      (renamingKey === key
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
  deviceDrafts.delete(renamingKey);
  renamingKey = null;
  renderEditor();
  editorOpen = false;
  closeHealth();
  $("device-workspace").classList.remove("editor-open");
  restoreFocus(selectedKey + ":select");
  $(selectedKey + ":select")?.scrollIntoView({ block: "nearest" });
}

function renderEditor() {
  const device = controller.catalog.devices.find((device) => device.key === selectedKey);
  $("device-editor").hidden = !device;
  $("device-workspace").classList.toggle("editor-open", editorOpen && !!device);
  if (!device) {
    selectHealth(null);
    return;
  }
  $("selected-name").textContent = device.name;
  $("selected-source").textContent = sourceLabels[device.source] || device.source;
  const canRename = controller.access.health || (controller.access.manage && device.source === "govee");
  const editingName = renamingKey === device.key && canRename;
  $("selected-name").hidden = editingName;
  $("device-name").hidden = !editingName;
  $("device-name").required = editingName;
  $("edit-device-name").hidden = !canRename || editingName;
  $("edit-device-name").setAttribute("aria-expanded", String(editingName));
  $("save-device-name").hidden = !editingName;
  $("detail-refresh").hidden = !controller.access.health;
  $("device-name").value = deviceDrafts.get(device.key) ?? device.name;
  $("editor-fields").hidden = !controller.access.manage;
  $("matter-group-form").hidden = controller.access.manage;
  if (controller.access.health) selectHealth(device.key);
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
      showTab("groups");
      $("group-name").focus();
    });
    groups.append(create);
  }
  setBusy();
}

function renderDevices() {
  renderFilters();
  const visible = controller.catalog.visible(searchQuery, inventoryFilters);
  if (!visible.some((device) => device.key === selectedKey)) {
    deviceDrafts.delete(renamingKey);
    renamingKey = null;
    selectedKey = visible[0]?.key ?? null;
    editorOpen = false;
  }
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
    select.append(
      element("span", device.name),
      element("span", sourceLabels[device.source] || device.source, "device-source"),
    );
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

function render() {
  $("device-count").textContent = controller.catalog.devices.length;
  $("type-count").textContent = controller.catalog.types.length;
  $("group-count").textContent = controller.catalog.groups.length;
  renderList("type", controller.catalog.types);
  renderList("group", controller.catalog.groups);
  renderDevices();
  setBusy();
}

async function saveAssignment() {
  const device = controller.catalog.devices.find((device) => device.key === selectedKey);
  if (!device || controller.pending || controller.stale) return;
  const data = { action: "device.assign", key: device.key };
  const groupIds = [...$("assigned-groups").querySelectorAll("input:checked")].map((input) => input.value);
  if (JSON.stringify([...groupIds].sort()) !== JSON.stringify([...device.groupIds].sort())) data.groupIds = groupIds;
  if (data.groupIds === undefined) return;
  await update(data);
}

$("device-name").addEventListener("input", () => deviceDrafts.set(selectedKey, $("device-name").value));
$("edit-device-name").addEventListener("click", () => {
  if (controller.pending || controller.stale || !selectedKey) return;
  renamingKey = selectedKey;
  renderEditor();
  $("device-name").focus();
  $("device-name").select();
});
$("device-rename").addEventListener("submit", async (event) => {
  event.preventDefault();
  const device = controller.catalog.devices.find((device) => device.key === selectedKey);
  if (!device || renamingKey !== device.key) return;
  const name = $("device-name").value.trim();
  let saved;
  if (device.source === "govee") saved = await update({ action: "device.rename", key: device.key, name });
  else {
    const path =
      device.source === "matter"
        ? `/api/matter/nodes/${device.key.slice("matter:".length)}/name`
        : `/api/devices/${encodeURIComponent(device.key.slice("health:".length))}`;
    saved = await update({ name }, path, "PATCH");
  }
  if (saved) {
    deviceDrafts.delete(device.key);
    if (renamingKey === device.key) renamingKey = null;
    if (controller.stale) {
      const savedDevice = controller.catalog.devices.find((entry) => entry.key === device.key);
      if (savedDevice) savedDevice.name = name;
    }
    renderEditor();
    restoreFocus("edit-device-name");
  }
});
document.addEventListener(sessionEndEvent, endSession);
document.addEventListener("health-data", (event) => {
  const focused = document.activeElement?.id;
  if (!controller.access.health) return;
  controller.catalog.loadHealth(event.detail);
  if ($("management").hidden) return;
  renderDevices();
  $("device-count").textContent = controller.catalog.devices.length;
  restoreFocus(focused);
});
document.addEventListener("device-selected", (event) => selectDevice(event.detail, true));
document.addEventListener("focusin", updateCommands);
$("editor-back").addEventListener("click", closeEditor);
$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  const username = $("username").value.trim();
  button.disabled = true;
  try {
    const data = { password: $("password").value, ...(username ? { username } : {}) };
    if (!(await controller.authenticate("login", data))) return;
    notice("");
    if (!(await load())) return;
    notice("Ready.");
    $(activeTab + "-tab").focus();
  } catch (reason) {
    error(reason, true);
  } finally {
    $("password").value = "";
    button.disabled = false;
  }
});
$("logout").addEventListener("click", async () => {
  try {
    const signingOut = controller.authenticate("logout", {});
    setBusy();
    if (!(await signingOut)) return;
    signedIn(false);
    notice("Sign in to manage devices.");
    $("password").focus();
  } catch (reason) {
    error(reason);
  } finally {
    setBusy();
  }
});
for (const id of ["refresh", "detail-refresh"])
  $(id).addEventListener("click", async () => {
    try {
      if (await load(true)) notice("Refreshed.");
    } catch (reason) {
      error(reason);
    }
  });
for (const key of Object.keys(inventoryFilters))
  $(key + "-filter").addEventListener("change", (event) => {
    inventoryFilters[key] = JSON.parse(event.target.value);
    editorOpen = false;
    renderDevices();
  });
$("clear-filters").addEventListener("click", () => {
  inventoryFilters = emptyFilters();
  renderDevices();
});
$("device-search").addEventListener("input", (event) => {
  searchQuery = event.target.value.trim();
  editorOpen = false;
  renderDevices();
});
$("device-search").addEventListener("keydown", (event) => {
  if ((event.key === "ArrowDown" || event.key === "Enter") && selectedKey) {
    event.preventDefault();
    selectDevice(selectedKey);
  }
});
for (const tab of tabs) {
  $(tab + "-tab").addEventListener("click", () => showTab(tab));
  $(tab + "-tab").addEventListener("keydown", (event) => {
    const available = tabs.filter((name) => !$(name + "-tab").hidden);
    let index = available.indexOf(tab);
    if (event.key === "ArrowRight") index = (index + 1) % available.length;
    else if (event.key === "ArrowLeft") index = (index + available.length - 1) % available.length;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = available.length - 1;
    else return;
    event.preventDefault();
    showTab(available[index], true);
  });
}
document.addEventListener("keydown", (event) => {
  if ($("management").hidden || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target;
  if (event.key === "Escape") {
    if (editingKey && activeTab === editingKey.split(":")[0] + "s") cancelRename();
    else if (renamingKey && target.closest("#device-rename") && !controller.pending) {
      deviceDrafts.delete(renamingKey);
      renamingKey = null;
      renderEditor();
      restoreFocus("edit-device-name");
    } else if (target === $("device-search") && searchQuery) {
      searchQuery = $("device-search").value = "";
      renderDevices();
    } else if (activeTab === "devices") closeEditor();
    return;
  }
  if (
    event.key === "ArrowDown" &&
    activeTab === "devices" &&
    selectedKey &&
    (target === $("devices-tab") || target === document.body)
  ) {
    event.preventDefault();
    selectDevice(selectedKey);
    return;
  }
  if (event.key !== "/" || target.matches("input, select, textarea") || target.isContentEditable) return;
  event.preventDefault();
  showTab("devices");
  closeEditor();
  $("device-search").focus();
});
for (const kind of ["type", "group"]) {
  $(kind + "-create").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await update({ action: kind + ".create", name: $(kind + "-name").value })) {
      $(kind + "-name").value = "";
      $(kind + "-name").focus();
    }
  });
}
load()
  .then((loaded) => {
    if (loaded) notice("Ready.");
  })
  .catch((reason) => {
    if (reason.status === 401) {
      signedIn(false);
      notice("Sign in to manage devices.");
    } else error(reason);
  });
