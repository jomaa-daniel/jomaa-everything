import { BootMode } from "../imaging/selection.js";
import { $, element, setText } from "./dom.js";
import { reachable } from "./board.js";

function targetStatus(board) {
  if (!reachable(board)) return "Disconnected";
  const { wifi, usb } = board;
  const links = [];
  if (usb?.available) links.push(usb.mode === BootMode.bootloader ? "USB BOOTSEL" : "USB");
  if (wifi?.available) {
    links.push("Wi-Fi");
    if (!wifi.configuration && !usb?.available) links.push("Needs imaging");
  }
  return links.join(" · ");
}

export function boardView(session) {
  let lastCards;
  const list = $("pico-list");
  function inventory() {
    const current = session.selection;
    const rows = session.boards.map((board) => ({ key: board.key, name: board.name, status: targetStatus(board) }));
    if (current && !current.standalone && !rows.some((row) => row.key === current.key)) {
      rows.push({ key: current.key, name: current.target.name, status: "Disconnected" });
    }
    const cards = JSON.stringify([current?.key, current?.saving, rows]);
    if (cards === lastCards) return;
    lastCards = cards;
    $("devices-empty").hidden = !!rows.length;
    list.replaceChildren(
      ...rows.map(({ key, name, status }) => {
        const card = element("li");
        const button = Object.assign(element("button"), { type: "button", disabled: !!current?.saving });
        button.dataset.target = key;
        button.ariaPressed = String(key === current?.key);
        button.append(element("strong", name), element("small", status));
        button.onclick = () => {
          if (key === session.selection?.key || !session.canLeave()) return;
          void session.choose(key);
          list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
        };
        card.append(button);
        return card;
      }),
    );
  }
  function status() {
    const board = session.selection;
    const live = board.simulating ? session.boards.find((item) => item.key === board.key) : board.target;
    const connected = reachable(live);
    const physical = connected && !board.virtual;
    const error = physical && !!board.inspectionError;
    const warning = physical && board.imageChanged;
    let message = "";
    if (!connected && !board.standalone) {
      message = board.draftSaved ? "Disconnected · Draft saved in this browser. Reconnect to apply." : "Disconnected";
    } else if (physical) {
      if (board.inspecting) message = "Reading installed image and wiring…";
      else if (board.usbBusy) message = "A USB imaging operation is active.";
      else if (error) message = "Could not read this Pico: " + board.inspectionError;
      else if (warning)
        message =
          "The Pico image changed while you were editing. Your draft is kept; review its saved connections or discard the draft.";
      else if (!board.applied)
        message = "Image this Pico with the current firmware over USB to read and configure its connections.";
    }
    const status = $("selection-status");
    setText("selection-status", message);
    $("retry-inspection").hidden = !error;
    status.classList.toggle("error", error);
    status.classList.toggle("warning", warning);
  }
  function action() {
    const board = session.selection;
    $("open-simulator").disabled = !session.catalog || session.pending;
    setText("open-simulator", board?.simulating ? "Stop simulation" : board ? "Simulate board" : "Open simulator");
  }
  function mode() {
    const board = session.selection;
    const shared = !!session.shared;
    $("simulator").hidden = !board?.virtual;
    $("simulator").toggleAttribute("data-read-only", shared);
    for (const input of $("simulator").querySelectorAll(".sim-actions button,.sim-controls input,.sim-controls select"))
      input.disabled = shared;
    $("sim-example").hidden = $("sim-oled-example").hidden = shared || !board?.standalone;
    $("apply-status").hidden = $("apply-error").hidden = !!board?.simulating;
    $("open-simulator").hidden = !!board?.standalone;
    $("open-simulator").setAttribute("aria-pressed", String(!!board?.simulating));
    action();
    setText("configuration-title", shared ? "Shared board" : board?.standalone ? "Simulator" : "Wiring board");
    setText("simulation-title", board?.simulating ? "Simulating this board" : "Virtual Pico");
  }
  function detail() {
    const board = session.selection;
    $("configuration").hidden = false;
    status();
    action();
    $("debug-panel").hidden = $("debug-toggle").hidden = !board.live;
    $("debug-toggle").disabled = !board.canCapture;
    $("features-empty").hidden = board.virtual || !reachable(board.target) || !board.needsFeature;
    $("open-imaging").hidden =
      board.virtual || board.inspecting || !!board.inspectionError || !!board.usbBusy || !board.target.usb?.available;
    $("parts-drawer").hidden = !board.editable;
    $("wiring-fields").disabled = board.saving;
    $("share-board").hidden = !session.owner || !!board.shared || (!board.hasBoardWiring && !board.virtual);
    $("share-board").disabled = session.pending;
    const dirty = board.dirty;
    const save = $("save");
    save.hidden = board.simulating || (!dirty && !board.saving);
    save.title = board.disconnected
      ? "Reconnect this Pico to apply the draft"
      : board.saveProblem || "Apply settings to this Pico";
    save.disabled = !board.canSave;
    setText("save", board.saving ? "Saving…" : "Save connections");
    setText("apply-status", board.saveStatus);
    $("discard").hidden = board.simulating || !dirty;
    $("discard").disabled = board.saving;
    const current = !board.simulating && board.wifiReady ? board.configuration : null;
    setText(
      "temperature-reading",
      current?.sensorError ||
        (current?.celsius != null ? `${current.celsius.toFixed(2)} °C / reported by MCP9808` : ""),
    );
  }
  function clear() {
    lastCards = undefined;
    list.replaceChildren();
    for (const id of ["workspace", "configuration", "share-board", "refresh", "open-simulator", "shared-drawings"])
      $(id).hidden = true;
    $("shared-drawings").replaceChildren();
    $("board-sharing").close();
    $("workspace").removeAttribute("data-shared");
  }
  return { inventory, detail, mode, clear, action, status };
}
