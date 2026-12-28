import { $, element, setText } from "./dom.js";
import { reachable } from "./board.js";

function targetStatus({ usb, wifi }) {
  const usbStatus = usb?.available ? (usb.mode === "bootsel" ? "USB BOOTSEL" : "USB") : "";
  const wifiStatus = wifi?.available ? "Wi-Fi" : "";
  if (!usbStatus && !wifiStatus) return "Disconnected";
  const needsImage = wifiStatus && !usbStatus && !wifi.configuration;
  return [usbStatus, wifiStatus, needsImage && "Needs imaging"].filter(Boolean).join(" · ");
}

export function boardView(session) {
  let lastCards;
  const list = $("pico-list");
  function inventory() {
    const current = session.selection;
    const entries = [...session.boards];
    if (current && !current.standalone && !entries.some((item) => item.key === current.key))
      entries.push({ ...current.target, usb: null, wifi: null });
    const cards = JSON.stringify([
      current?.key,
      current?.saving,
      entries.map((board) => [board.key, board.name, targetStatus(board)]),
    ]);
    if (cards === lastCards) return;
    lastCards = cards;
    $("devices-empty").hidden = entries.length > 0;
    list.replaceChildren(
      ...entries.map((target) => {
        const card = element("li");
        const button = element("button");
        button.type = "button";
        button.dataset.target = target.key;
        button.setAttribute("aria-pressed", String(target.key === current?.key));
        button.disabled = Boolean(current?.saving);
        button.append(element("strong", target.name), element("small", targetStatus(target)));
        button.onclick = () => {
          if (
            session.selection?.key === target.key ||
            (session.selection?.unsavedChanges && !confirm("Discard unsaved connection changes?"))
          )
            return;
          void session.choose(target);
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
    const message = board.standalone
      ? ""
      : !reachable(live)
        ? board.draftSaved
          ? "Disconnected · Draft saved in this browser. Reconnect to apply."
          : "Disconnected"
        : board.simulating
          ? ""
          : board.inspecting
            ? "Reading installed image and wiring…"
            : board.usbBusy
              ? "A USB imaging operation is active."
              : board.inspectionError
                ? `Could not read this Pico: ${board.inspectionError}`
                : board.imageChanged
                  ? "The Pico image changed while you were editing. Your draft is kept; review its saved connections or discard the draft."
                  : board.applied
                    ? ""
                    : "Image this Pico with the current firmware over USB to read and configure its connections.";
    setText("selection-status", message);
    $("retry-inspection").hidden = board.simulating || !reachable(live) || !board.inspectionError;
    $("selection-status").classList.toggle("error", !!(!board.simulating && reachable(live) && board.inspectionError));
    $("selection-status").classList.toggle("warning", !!(!board.simulating && reachable(live) && board.imageChanged));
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
    $("save").hidden = board.simulating || (!board.dirty && !board.saving);
    $("save").title = board.disconnected
      ? "Reconnect this Pico to apply the draft"
      : board.saveProblem || "Apply settings to this Pico";
    $("save").disabled = !board.canSave;
    setText("save", board.saving ? "Saving…" : "Save connections");
    setText("apply-status", board.saveStatus);
    $("discard").hidden = board.simulating || !board.dirty;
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
    $("workspace").hidden =
      $("configuration").hidden =
      $("share-board").hidden =
      $("refresh").hidden =
      $("open-simulator").hidden =
        true;
    $("shared-drawings").hidden = true;
    $("shared-drawings").replaceChildren();
    $("board-sharing").close();
    $("workspace").removeAttribute("data-shared");
  }
  return { inventory, detail, mode, clear, action, status };
}
