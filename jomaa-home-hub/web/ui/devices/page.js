import { accessDenied } from "../../json-client.js";
import { $, restoreFocus, bindLogin, mountPage } from "../dom.js";
import { inventoryView } from "./inventory.js";
import { collections } from "./collections.js";
import { panels, tabs } from "./workspace.js";
import { updateCommands } from "./hints.js";

function notice(textContent, className = "") {
  Object.assign($("notice"), { textContent, className });
}

function setupTabs(workspace, show) {
  const controls = new Map(tabs.map((tab) => [tab, $(tab.id + "-tab")]));
  for (const [tab, button] of controls) {
    button.onclick = () => show(tab);
    button.onkeydown = (event) => {
      const next = workspace.destination(tab, event.key);
      if (!next) return;
      event.preventDefault();
      show(next);
      controls.get(next).focus();
    };
  }
  return () => {
    const selected = workspace.tab;
    history.replaceState(null, "", "#" + selected.id);
    const allowed = workspace.available;
    for (const [tab, button] of controls) {
      button.hidden = !allowed.includes(tab);
      button.setAttribute("aria-selected", String(tab === selected));
      button.tabIndex = tab === selected ? 0 : -1;
      $(tab.id + "-panel").hidden = tab !== selected;
    }
  };
}

export function mountDevices({ controller, workspace, createHealth, createImaging, emptyFilter, updateUIHints }) {
  const management = $("management");
  const hints = () => updateCommands(workspace, updateUIHints);
  const renderTabs = setupTabs(workspace, showTab);
  const imaging = createImaging(endSession);
  const health = createHealth({
    select: (key) => inventory.select(key, true),
    denied: endSession,
    receive(result) {
      if (!controller.access.health) return;
      controller.catalog.loadHealth(result);
      if (management.hidden) return;
      const focus = document.activeElement.id;
      inventory.render();
      restoreFocus(focus);
    },
  });
  const options = { controller, workspace, update, setBusy };
  const lists = collections(options);
  const inventory = inventoryView({ ...options, showTab, health, emptyFilter });

  function setBusy() {
    const controls = document.querySelectorAll(
      "#editor-fields,#device-name,#save-device-name,#edit-device-name,:is(#type-create,#group-create,#type-list,#group-list) :is(input,button)",
    );
    for (const input of controls) input.disabled = controller.locked;
    $("detail-refresh").disabled = $("refresh").disabled = controller.pending;
    hints();
  }

  function session(open) {
    $("page-loading").hidden = true;
    $("login-section").hidden = open;
    for (const control of [management, $("logout"), $("refresh"), $("command-hints"), $("node-picker")])
      control.hidden = !open;
    imaging.session(open && controller.access.health);
    if (open) return;
    controller.reset();
    workspace.reset();
    health.reset();
    $("device-search").value = "";
    for (const id of ["assigned-groups", "assignment-rows", "type-list", "group-list"]) $(id).replaceChildren();
  }
  function endSession() {
    session(false);
    notice("Session ended. Sign in to continue.", "error");
  }
  function failure(error, login = false) {
    if (accessDenied(error)) {
      if (!login && !error.missingAccess) return endSession();
      session(false);
    }
    notice(error.message || "Request failed", "error");
  }
  function showTab(tab) {
    workspace.change(tab);
    renderTabs();
    if (workspace.tab !== panels.devices) health.pause();
    else if (controller.access.health) health.select(workspace.device);
    hints();
  }

  async function load(force = false) {
    const focus = document.activeElement.id;
    if (management.hidden) {
      $("page-loading").hidden = false;
      $("login-section").hidden = true;
    }
    try {
      return await controller.load(async (request) => {
        try {
          if (controller.access.health) await health.load(force, request.signal);
          else health.reset();
        } finally {
          if (request.isCurrent()) {
            session(true);
            lists.render();
            inventory.render();
            showTab(workspace.tab);
            restoreFocus(focus);
          }
        }
      });
    } catch (error) {
      if (management.hidden) session(false);
      throw error;
    } finally {
      if (!management.hidden) setBusy();
    }
  }

  function saving() {
    setBusy();
    notice("Saving…");
  }
  async function update(change, draft, returnTo) {
    if (controller.locked) return false;
    const focus = document.activeElement.id;
    try {
      const result = await controller.save(change, {
        reload: load,
        onStart: saving,
        onWrite: () => workspace.finish(draft),
      });
      if (!result) return false;
      if (result.refreshError)
        notice(
          "Changes saved, but refresh failed. Refresh to continue editing. " + result.refreshError.message,
          "error",
        );
      else notice("Changes saved.", "success");
      return true;
    } catch (error) {
      failure(error);
      if (!management.hidden) inventory.render();
      return false;
    } finally {
      if (!management.hidden) {
        setBusy();
        if (document.activeElement === document.body || document.activeElement.id === focus)
          restoreFocus($(focus) ? focus : (returnTo ?? workspace.selected + ":select"));
      }
    }
  }

  document.addEventListener("focusin", hints);
  document.addEventListener("keydown", (event) => {
    if (management.hidden || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
    const { key, target } = event;
    if (key === "Escape") {
      if (workspace.edit && workspace.tab.collection === workspace.edit.collection) lists.cancelRename();
      else inventory.escape(target);
    } else if (
      key === "ArrowDown" &&
      workspace.tab === panels.devices &&
      workspace.selected &&
      (target === $("devices-tab") || target === document.body)
    ) {
      event.preventDefault();
      inventory.select(workspace.selected);
    } else if (key === "/" && !target.matches("input,select,textarea") && !target.isContentEditable) {
      event.preventDefault();
      showTab(panels.devices);
      inventory.close();
      $("device-search").focus();
    }
  });

  const prompt = () => {
    session(false);
    notice("Sign in to manage devices.");
  };
  async function open(credentials) {
    try {
      if (credentials) {
        if (!(await controller.signIn(credentials))) return;
        notice("");
      }
      if (!(await load())) return;
      notice("Ready.");
      if (credentials) $(workspace.tab.id + "-tab").focus();
    } catch (error) {
      if (!credentials && error.status === 401) return prompt();
      failure(error, !!credentials);
    }
  }
  bindLogin(open);
  $("logout").onclick = async () => {
    try {
      const leaving = controller.signOut();
      setBusy();
      if (await leaving) {
        prompt();
        $("password").focus();
      }
    } catch (error) {
      failure(error);
    } finally {
      setBusy();
    }
  };
  $("refresh").onclick = $("detail-refresh").onclick = async () => {
    try {
      if (await load(true)) notice("Refreshed.");
    } catch (error) {
      failure(error);
    }
  };
  mountPage(open, () => session(false));
}
