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

function protectDraft(session) {
  let confirmed = false;
  document.addEventListener("click", (event) => {
    if (!session.selection?.unsavedChanges || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target.closest("a[href]");
    if (!link || link.target === "_blank") return;
    const { pathname, search } = new URL(link.href, location.href);
    if (pathname === location.pathname && search === location.search) return;
    confirmed = session.canLeave();
    if (!confirmed) event.preventDefault();
  });
  window.addEventListener("pageshow", () => {
    confirmed = false;
  });
  window.addEventListener("beforeunload", (event) => {
    if (confirmed || !session.selection?.unsavedChanges) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

function mountBoard(session) {
  const { client } = session.gateway;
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
  const view = boardView(session, {
    render,
    closeSharing,
    confirmStrip: observations.strip,
    leaveSelection() {
      capture.stop();
      simulation.stop();
      observations.reset();
      selectFan(null);
      scene.clear();
      if (session.selection?.virtual) notice("");
    },
    example(drawing, display) {
      notice("");
      scene.load(drawing);
      simulation.controls(drawing.controls);
      render();
      if (display) $("format-layout").click();
      $("simulator").scrollIntoView({ block: "nearest" });
    },
    beginSave() {
      capture.stop();
      release();
    },
  });

  function render() {
    const board = session.selection;
    if (!board) return;
    if (!board.canCapture) capture.stop();
    selectFan(board.fan?.id ?? null, board.catalog.pollMilliseconds);
    view.detail();
    scene.render();
  }
  function release() {
    scene.release();
    setText("apply-error", "");
  }
  $("wiring-form").onsubmit = (event) => {
    event.preventDefault();
    void session.save();
  };
  $("refresh").onclick = () => session.refresh();
  $("retry-inspection").onclick = () => session.inspect();
  $("discard").onclick = () => {
    release();
    session.selection.discard();
    render();
  };
  $("open-simulator").onclick = () => {
    if (session.pending) return;
    const board = session.selection;
    if (!board) return session.openExample();
    if (!scene.diagram || board.standalone) return;
    scene.release();
    if (board.simulating) {
      simulation.stop();
      scene.stopPreview();
      void session.refresh(true);
    } else {
      capture.stop();
      board.startSimulation();
      scene.load();
      simulation.controls(scene.diagram.controls);
    }
    view.mode();
    render();
  };
  const replace = (display) => () => {
    if (session.shared) return;
    if (confirm("Replace the saved simulator drawing? Physical wiring stays unchanged."))
      session.openExample(true, display);
  };
  $("sim-example").onclick = replace(false);
  $("sim-oled-example").onclick = replace(true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      capture.stop();
      observations.reset();
    }
    session.setVisible(!document.hidden);
  });
  return view;
}

const client = createJsonClient();
const session = new BoardSession(new BoardGateway(client), mountBoard);
protectDraft(session);
bindAccess(client, session, $("prototype-link"));
