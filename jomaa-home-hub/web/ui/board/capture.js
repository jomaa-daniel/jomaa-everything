import { $, setText, denied } from "./dom.js";
import { configurationTag } from "/debug/pico-pins.js";
import { showSamples } from "./sample-view.js";
import { RequestScope } from "/home/request-scope.js";

export function liveCapture(session, observations) {
  const pending = new RequestScope().operation();
  let owner;
  let timer;
  function stop() {
    owner = undefined;
    clearTimeout(timer);
    pending.cancel();
    observations.clearCapture();
    $("debug-toggle").setAttribute("aria-pressed", "false");
    setText("debug-toggle", "Start debug");
    $("debug-view").hidden = true;
    $("debug-details").open = false;
    for (const id of ["debug-rows", "fan-plot", "sensor-plot"]) $(id).replaceChildren();
    $("sensor-stream").hidden = $("fan-stream").hidden = $("encoder-stream").hidden = $("fan-key").hidden = true;
    setText("debug-stats", "");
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
  $("debug-toggle").onclick = () => {
    if (owner) return stop();
    if (!session.selection?.canCapture) return;
    owner = session.selection;
    $("debug-toggle").setAttribute("aria-pressed", "true");
    setText("debug-toggle", "Stop debug");
    setText("debug-state", "Starting capture…");
    $("debug-view").hidden = false;
    void read(owner);
  };
  return { stop };
}
