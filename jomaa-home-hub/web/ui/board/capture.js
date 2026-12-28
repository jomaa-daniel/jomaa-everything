import { $, setText, denied } from "./dom.js";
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

  function read() {
    if (!owner) return;
    if (owner !== session.selection || !owner.canCapture) return stop();
    let delay = owner.catalog.pollMilliseconds;
    return pending.run(
      (signal) => session.gateway.capture(owner.wifi.id, signal),
      (data) => {
        delay = data.reportMilliseconds;
        observations.capture(data, owner.applied);
        showSamples(data, owner);
      },
      (error) => {
        if (denied(error)) session.failed(error);
        else setText("debug-state", "Stream paused · " + error.message);
      },
      () => {
        timer = setTimeout(read, delay);
      },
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
    void read();
  };
  return { stop };
}
