import { BootMode } from "../imaging/selection.js";
import { $, element, setText, notice } from "./dom.js";
import { reachable } from "./board.js";

function connectionText({ wifi, usb }) {
  if (!usb?.available && !wifi?.available) return "Disconnected";
  const wired = usb?.mode === BootMode.bootloader ? "USB BOOTSEL" : "USB";
  if (!wifi?.available) return wired;
  if (usb?.available) return wired + " · Wi-Fi";
  return wifi.configuration ? "Wi-Fi" : "Wi-Fi · Needs imaging";
}
function connectionStatus(board, online) {
  if (!online && !board.standalone)
    return board.draftSaved ? "Disconnected · Draft saved in this browser. Reconnect to apply." : "Disconnected";
  if (board.virtual) return "";
  if (board.inspecting) return "Reading installed image and wiring…";
  if (board.usbBusy) return "A USB imaging operation is active.";
  if (board.inspectionError) return "Could not read this Pico: " + board.inspectionError;
  if (board.imageChanged)
    return "The Pico image changed while you were editing. Your draft is kept; review its saved connections or discard the draft.";
  return board.applied
    ? ""
    : "Image this Pico with the current firmware over USB to read and configure its connections.";
}

function updateStatus({ selection, boards }) {
  const live = selection.simulating ? boards.find((board) => board.key === selection.key) : selection.target;
  const online = reachable(live);
  const physical = !selection.virtual && online;
  const error = physical && !!selection.inspectionError;
  const status = $("selection-status");
  status.classList.toggle("error", error);
  status.classList.toggle("warning", physical && selection.imageChanged);
  $("retry-inspection").hidden = !error;
  setText("selection-status", connectionStatus(selection, online));
}

function saveControls(board) {
  const { simulating, dirty, saving, disconnected } = board;
  const hint = disconnected
    ? "Reconnect this Pico to apply the draft"
    : board.saveProblem || "Apply settings to this Pico";
  Object.assign($("save"), {
    hidden: simulating || !(saving || dirty),
    disabled: !board.canSave,
    title: hint,
    textContent: saving ? "Saving…" : "Save connections",
  });
  Object.assign($("discard"), { hidden: simulating || !dirty, disabled: saving });
  $("wiring-fields").disabled = saving;
  setText("apply-status", board.saveStatus);
}
function temperature(board) {
  if (board.simulating || !board.wifiReady) return "";
  const { sensorError, celsius } = board.configuration;
  if (sensorError) return sensorError;
  return celsius == null ? "" : celsius.toFixed(2) + " °C / reported by MCP9808";
}

export function boardView(session, effects) {
  const list = $("pico-list"),
    workspace = $("workspace"),
    refresh = $("refresh");
  const simulator = $("simulator"),
    toggle = $("open-simulator");
  function action() {
    const current = session.selection;
    toggle.disabled = !session.catalog || session.pending;
    toggle.ariaPressed = String(!!current?.simulating);
    toggle.hidden = !!current?.standalone;
    const title = current?.simulating ? "Stop simulation" : "Simulate board";
    setText("open-simulator", current ? title : "Open simulator");
  }
  function inventory() {
    action();
    const current = session.selection;
    if (current?.simulating) updateStatus(session);
    const boards = [...session.boards];
    if (current && !current.standalone && !boards.some((item) => item.key === current.key))
      boards.push({ key: current.key, name: current.target.name });
    $("devices-empty").hidden = !!boards.length;
    while (list.childElementCount > boards.length) list.lastElementChild.remove();
    boards.forEach((board, i) => {
      const row = list.children[i];
      let button = row?.firstElementChild;
      if (button?.dataset.target !== board.key) {
        const next = element("li");
        button = Object.assign(element("button"), { type: "button", onclick: () => session.choose(board.key) });
        button.dataset.target = board.key;
        button.append(element("strong"), element("small"));
        next.append(button);
        if (row) row.replaceWith(next);
        else list.append(next);
      }
      button.disabled = !!current?.saving;
      button.ariaPressed = String(current?.key === board.key);
      button.firstElementChild.textContent = board.name;
      button.lastElementChild.textContent = connectionText(board);
    });
  }
  function mode() {
    const current = session.selection,
      shared = !!session.shared;
    workspace.toggleAttribute("data-shared", shared);
    refresh.hidden = shared;
    simulator.hidden = !current?.virtual;
    simulator.toggleAttribute("data-read-only", shared);
    const controls = simulator.querySelectorAll(".sim-actions button,.sim-controls input,.sim-controls select");
    controls.forEach((node) => {
      node.disabled = shared;
    });
    $("sim-example").hidden = $("sim-oled-example").hidden = shared || !current?.standalone;
    $("apply-error").hidden = $("apply-status").hidden = !!current?.simulating;
    setText("configuration-title", shared ? "Shared board" : current?.standalone ? "Simulator" : "Wiring board");
    setText("simulation-title", current?.simulating ? "Simulating this board" : "Virtual Pico");
    action();
  }
  function detail() {
    const current = session.selection;
    $("configuration").hidden = false;
    $("debug-panel").hidden = !current.live;
    Object.assign($("debug-toggle"), { hidden: !current.live, disabled: !current.canCapture });
    Object.assign($("share-board"), { hidden: !session.canShare, disabled: session.pending });
    $("parts-drawer").hidden = !current.editable;
    $("features-empty").hidden = !(current.needsFeature && reachable(current.target) && !current.virtual);
    const usb = current.target.usb?.available && !current.usbBusy && !current.inspectionError;
    $("open-imaging").hidden = !usb || current.virtual || current.inspecting;
    setText("temperature-reading", temperature(current));
    updateStatus(session);
    saveControls(current);
    action();
  }
  return {
    ...effects,
    notice,
    mode,
    detail,
    inventory,
    reset() {
      effects.leaveSelection();
      effects.closeSharing();
      list.replaceChildren();
      $("board-sharing").close();
      $("shared-drawings").replaceChildren();
      workspace.removeAttribute("data-shared");
      for (const control of [workspace, refresh, toggle, $("configuration"), $("share-board"), $("shared-drawings")])
        control.hidden = true;
    },
    enter({ edit, requested }) {
      workspace.hidden = false;
      $("prototype-link").hidden = !edit || requested !== null;
      mode();
    },
    selected() {
      refresh.disabled = false;
      setText("apply-error", "");
      mode();
      inventory();
    },
    refreshing(value) {
      refresh.disabled = value;
    },
    saveFailed({ message }) {
      setText("apply-error", `Save was not confirmed: ${message}. Check reported connections before retrying.`);
    },
  };
}
