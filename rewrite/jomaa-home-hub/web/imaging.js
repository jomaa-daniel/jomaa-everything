import { createJsonClient } from "/home/json-client.js";
import { setupSharing } from "/debug/sharing.js";
import { setupFanControl } from "/manage/fan-control.js";
import { wireActivity } from "/manage/wire-activity.js";
import { bindAccess } from "./ui/board/access.js";
import { BoardGateway, devicesPath } from "./ui/board/gateway.js";
import { BoardSession } from "./ui/board/session.js";
import { boardView } from "./ui/board/board-view.js";
import { BoardCanvas } from "./ui/board/canvas.js";
import { wireObservations } from "./ui/board/observations.js";
import { liveCapture } from "./ui/board/capture.js";
import { simulator } from "./ui/board/simulator.js";
import { $, denied, notice, setText } from "./ui/board/dom.js";

const client = createJsonClient();
const session = new BoardSession(new BoardGateway(client), {
  render,
  notice,
  leaveSelection,
  enter(access) {
    $("workspace").hidden = false;
    $("prototype-link").hidden = !access.edit || access.requested !== null;
    $("refresh").hidden = false;
    view.mode();
  },
  enterShared() {
    $("workspace").setAttribute("data-shared", "");
    $("refresh").hidden = true;
  },
  reset() {
    leaveSelection();
    closeSharing();
    selectFan(null);
    scene.clear();
    view.clear();
  },
  refreshing(busy) {
    $("refresh").disabled = busy;
  },
  inventory() {
    view.action();
    view.inventory();
    if (session.selection?.simulating) view.status();
  },
  selected() {
    $("refresh").disabled = false;
    setText("apply-error", "");
    view.mode();
    view.inventory();
  },
  example(drawing, display) {
    notice("");
    scene.clear();
    scene.load(drawing);
    simulation.controls(drawing.controls);
    render();
    if (display) $("format-layout").click();
    $("simulator").scrollIntoView({ block: "nearest" });
  },
  confirmStrip(strip) {
    observations.strip(strip);
  },
  beginSave() {
    capture.stop();
    scene.release();
    setText("apply-error", "");
  },
  saveFailed(error) {
    setText("apply-error", `Save was not confirmed: ${error.message}. Check reported connections before retrying.`);
  },
});
const view = boardView(session);
const activity = wireActivity($("wire-traces"));
const observations = wireObservations(() => session.selection, activity);
const capture = liveCapture(session, observations);
const scene = new BoardCanvas(session, activity, { render, simulate: () => simulation.schedule() });
const simulation = simulator(scene, session, observations);
const closeSharing = setupSharing(client, simulation.snapshot);
const selectFan = setupFanControl(
  client,
  devicesPath,
  (error) => {
    if (!denied(error)) return false;
    session.failed(error);
    return true;
  },
  observations.fan,
);

function render() {
  const current = session.selection;
  if (!current) return;
  selectFan(current.fan?.id ?? null, current.catalog.pollMilliseconds);
  if (!current.canCapture) capture.stop();
  view.detail();
  scene.render();
}
function leaveSelection() {
  capture.stop();
  simulation.stop();
  observations.reset();
  scene.release();
  if (session.selection?.virtual) notice("");
}

$("wiring-form").onsubmit = (event) => {
  event.preventDefault();
  void session.save();
};
$("refresh").onclick = () => void session.refresh();
$("discard").onclick = () => {
  session.selection.discard();
  scene.release();
  setText("apply-error", "");
  render();
};
$("retry-inspection").onclick = () => void session.inspect();
$("open-simulator").onclick = () => {
  if (session.pending) return;
  const selected = session.selection;
  if (!selected) return session.openExample();
  if (selected.standalone || !scene.diagram) return;
  scene.release();
  if (selected.simulating) {
    simulation.stop();
    scene.stopPreview();
    void session.refresh(true);
  } else {
    capture.stop();
    selected.startSimulation();
    scene.load();
    simulation.controls(scene.diagram.controls);
  }
  view.mode();
  render();
};
for (const [id, display] of [
  ["sim-example", false],
  ["sim-oled-example", true],
]) {
  $(id).onclick = () => {
    if (!session.shared && confirm("Replace the saved simulator drawing? Physical wiring stays unchanged."))
      session.openExample(true, display);
  };
}
let leaving = false;
document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (
    !link ||
    link.target === "_blank" ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !session.selection?.unsavedChanges
  )
    return;
  const destination = new URL(link.href, location.href);
  if (destination.pathname === location.pathname && destination.search === location.search) return;
  leaving = confirm("Discard unsaved connection changes?");
  if (!leaving) event.preventDefault();
});
window.addEventListener("beforeunload", (event) => {
  if (session.selection?.unsavedChanges && !leaving) {
    event.preventDefault();
    event.returnValue = "";
  }
});
window.addEventListener("pageshow", () => {
  leaving = false;
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    capture.stop();
    observations.reset();
  }
  session.setVisible(!document.hidden);
});
bindAccess(
  client,
  {
    open: (access, failed, request) => session.open(access, failed, request),
    close: () => session.close(),
    forget: () => session.forget(),
    canLeave: () => !session.selection?.unsavedChanges || confirm("Discard unsaved connection changes and sign out?"),
  },
  $("prototype-link"),
);
