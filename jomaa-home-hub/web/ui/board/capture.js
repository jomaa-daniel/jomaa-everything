import { $, setText, denied } from "./dom.js";
import { configurationTag } from "/debug/pico-pins.js";
import { showSamples } from "./sample-view.js";
import { RequestScope } from "/home/request-scope.js";

export function liveCapture(session, observations) {
  const pending = new RequestScope().operation();
  const toggle = $("debug-toggle");
  let owner, timer;
  function select(board) {
    owner = board;
    toggle.ariaPressed = String(!!board);
    toggle.textContent = board ? "Stop debug" : "Start debug";
    $("debug-view").hidden = !board;
  }
  function stop() {
    select(null);
    clearTimeout(timer);
    pending.cancel();
    observations.clearCapture();
    $("debug-details").open = false;
    for (const id of ["sensor-stream", "fan-stream", "encoder-stream", "fan-key"]) $(id).hidden = true;
    for (const id of ["debug-rows", "fan-plot", "sensor-plot", "debug-stats"]) $(id).replaceChildren();
  }

  function read(board) {
    if (board !== owner) return;
    if (board !== session.selection || !board.canCapture) return stop();
    const { id } = board.wifi;
    const version = configurationTag(board.configuration);
    const again = (delay) => {
      timer = setTimeout(() => read(board), delay);
    };
    const current = (publish) => (value) => {
      if (board !== owner || board !== session.selection || !board.canCapture) return stop();
      if (board.wifi.id !== id || version !== configurationTag(board.configuration))
        return again(board.catalog.pollMilliseconds);
      publish(value);
    };
    return pending.run(
      (signal) => session.gateway.capture(id, signal),
      current((data) => {
        observations.capture(data, board.applied);
        showSamples(data, board);
        again(data.reportMilliseconds);
      }),
      current((error) => {
        if (denied(error)) return session.failed(error);
        setText("debug-state", "Stream paused · " + error.message);
        again(board.catalog.pollMilliseconds);
      }),
    );
  }
  toggle.onclick = () => {
    if (owner) return stop();
    if (!session.selection?.canCapture) return;
    select(session.selection);
    setText("debug-state", "Starting capture…");
    void read(owner);
  };
  return { stop };
}
