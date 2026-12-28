import { $, restoreFocus } from "../dom.js";
import { inventoryView } from "./inventory.js";
import { collections } from "./collections.js";
import { panels, tabs } from "./workspace.js";
import { updateCommands } from "./hints.js";

function notice(text, state = "") {
  $("notice").textContent = text;
  $("notice").className = state;
}
export function mountDevices({ controller, workspace, createHealth, createImaging, emptyFilter, updateUIHints }) {
  const health = createHealth({
    denied: endSession,
    select: (key) => inventory.select(key, true),
    receive: (result) => {
      if (!controller.access.health) return;
      const focus = document.activeElement.id;
      controller.catalog.loadHealth(result);
      if (!$("management").hidden) {
        inventory.render();
        restoreFocus(focus);
      }
    },
  });
  const imaging = createImaging(endSession);
  const options = { controller, workspace, update, setBusy };
  const views = collections(options);
  const inventory = inventoryView({ ...options, showTab, health, emptyFilter });
  const hints = () => updateCommands(workspace, updateUIHints);

  function setBusy() {
    for (const id of ["editor-fields", "device-name", "save-device-name", "edit-device-name"])
      $(id).disabled = controller.locked;
    $("detail-refresh").disabled = $("refresh").disabled = controller.pending;
    for (const region of ["type-create", "group-create", "type-list", "group-list"]) {
      for (const control of $(region).querySelectorAll("input,button")) control.disabled = controller.locked;
    }
    hints();
  }

  function signedIn(value) {
    imaging.session(value && controller.access.health);
    $("page-loading").hidden = true;
    $("login-section").hidden = value;
    for (const id of ["management", "logout", "refresh", "command-hints", "node-picker"]) $(id).hidden = !value;
    if (value) return;
    health.reset();
    controller.reset();
    workspace.reset();
    $("device-search").value = "";
    $("assigned-groups").replaceChildren();
    $("assignment-rows").replaceChildren();
    $("type-list").replaceChildren();
    $("group-list").replaceChildren();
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

  function showTab(tab, focus = false) {
    workspace.change(tab);
    const active = workspace.tab;
    history.replaceState(null, "", "#" + active.id);
    for (const link of tabs) {
      const button = $(link.id + "-tab");
      button.hidden = !link.allowed(controller.access);
      button.setAttribute("aria-selected", String(link === active));
      button.tabIndex = link === active ? 0 : -1;
      $(link.id + "-panel").hidden = link !== active;
    }
    if (active !== panels.devices) health.pause();
    else if (controller.access.health) health.select(workspace.device);
    hints();
    if (focus) $(active.id + "-tab").focus();
  }

  async function load(refreshHistory = false) {
    const focused = document.activeElement.id;
    if ($("management").hidden) {
      $("page-loading").hidden = false;
      $("login-section").hidden = true;
    }
    try {
      const loaded = await controller.load(async (operation) => {
        try {
          if (controller.access.health) await health.load(refreshHistory, operation.signal);
          else health.reset();
        } finally {
          if (operation.isCurrent()) {
            signedIn(true);
            views.render();
            inventory.render();
            setBusy();
            showTab(workspace.tab);
            restoreFocus(focused);
          }
        }
      });
      if (loaded) setBusy();
      return loaded;
    } catch (reason) {
      if ($("management").hidden) signedIn(false);
      throw reason;
    }
  }
  async function update(change, draft, returnTo) {
    if (controller.locked) return false;
    const focused = document.activeElement.id;
    try {
      const result = await controller.save(change, {
        reload: load,
        onStart() {
          setBusy();
          notice("Saving…");
        },
        onWrite() {
          if (draft) workspace.finish(draft);
        },
      });
      if (!result) return false;
      if (result.refreshError)
        error(
          new Error("Changes saved, but refresh failed. Refresh to continue editing. " + result.refreshError.message),
        );
      else notice("Changes saved.", "success");
      return true;
    } catch (reason) {
      error(reason);
      if (!$("management").hidden) inventory.render();
      return false;
    } finally {
      if (!$("management").hidden) {
        setBusy();
        if (document.activeElement === document.body || document.activeElement.id === focused)
          restoreFocus($(focused) ? focused : (returnTo ?? workspace.selected + ":select"));
      }
    }
  }

  function bindTab(tab) {
    const button = $(tab.id + "-tab");
    button.onclick = () => showTab(tab);
    button.onkeydown = (event) => {
      const available = tabs.filter((page) => page.allowed(controller.access));
      const index = available.indexOf(tab);
      let next;
      if (event.key === "ArrowRight") next = available[(index + 1) % available.length];
      if (event.key === "ArrowLeft") next = available[(index + available.length - 1) % available.length];
      if (event.key === "Home") next = available[0];
      if (event.key === "End") next = available.at(-1);
      if (!next) return;
      event.preventDefault();
      showTab(next, true);
    };
  }
  tabs.forEach(bindTab);
  document.addEventListener("focusin", hints);
  document.addEventListener("keydown", (event) => {
    if ($("management").hidden || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target;
    if (event.key === "Escape") {
      if (workspace.edit && workspace.tab.collection === workspace.edit.collection) views.cancelRename();
      else inventory.escape(target);
      return;
    }
    if (
      event.key === "ArrowDown" &&
      workspace.tab === panels.devices &&
      workspace.selected &&
      (target === $("devices-tab") || target === document.body)
    ) {
      event.preventDefault();
      inventory.select(workspace.selected);
      return;
    }
    if (event.key !== "/" || target.matches("input, select, textarea") || target.isContentEditable) return;
    event.preventDefault();
    showTab(panels.devices);
    inventory.close();
    $("device-search").focus();
  });

  $("login-form").onsubmit = async (event) => {
    event.preventDefault();
    const button = event.submitter;
    const username = $("username").value.trim();
    button.disabled = true;
    try {
      const credentials = { password: $("password").value, ...(username ? { username } : {}) };
      if (!(await controller.signIn(credentials))) return;
      notice("");
      if (!(await load())) return;
      notice("Ready.");
      $(workspace.tab.id + "-tab").focus();
    } catch (reason) {
      error(reason, true);
    } finally {
      $("password").value = "";
      button.disabled = false;
    }
  };
  $("logout").onclick = async () => {
    try {
      const request = controller.signOut();
      setBusy();
      if (!(await request)) return;
      signedIn(false);
      notice("Sign in to manage devices.");
      $("password").focus();
    } catch (reason) {
      error(reason);
    } finally {
      setBusy();
    }
  };
  for (const button of [$("refresh"), $("detail-refresh")])
    button.onclick = async () => {
      try {
        if (await load(true)) notice("Refreshed.");
      } catch (reason) {
        error(reason);
      }
    };
  async function start() {
    try {
      if (await load()) notice("Ready.");
    } catch (reason) {
      if (reason.status !== 401) return error(reason);
      signedIn(false);
      notice("Sign in to manage devices.");
    }
  }
  window.addEventListener("pagehide", () => signedIn(false));
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void start();
  });
  void start();
}
