import { $ } from "../dom.js";
import { stamp } from "./facts.js";
import { renderCaptures } from "./capture-view.js";

export function bindCaptures({ gateway, scope, fail, denied }) {
  const lines = new Map();
  const section = $("i2c-section"),
    more = $("i2c-more"),
    toggle = $("i2c-pause"),
    status = $("i2c-status");
  const page = scope.operation(),
    probe = scope.operation();
  let stream,
    id,
    limit,
    cursor,
    paused = false;
  function stop() {
    page.cancel();
    probe.cancel();
    stream?.close();
    stream = undefined;
    more.disabled = false;
  }
  function pause(value) {
    paused = value;
    toggle.textContent = paused ? "Resume" : "Pause";
    if (!paused) return open();
    stop();
    status.textContent = "Paused";
  }
  function display({ logs, nextCursor }) {
    for (const row of logs) lines.set(row.id, row);
    cursor = nextCursor;
    renderCaptures(lines, cursor);
  }
  function select(device, count) {
    stop();
    id = device;
    limit = count;
    lines.clear();
    section.open = false;
    pause(false);
    display({ logs: [], nextCursor: null });
  }
  function older() {
    if (!id || cursor === null) return;
    if (!paused) pause(true);
    more.disabled = true;
    return page.run(
      (signal) => gateway.earlier(id, cursor, signal),
      display,
      fail,
      () => (more.disabled = false),
    );
  }
  function open() {
    if (
      paused ||
      stream ||
      !id ||
      !section.open ||
      $("devices-panel").hidden ||
      !$("device-editor").getClientRects().length
    )
      return;
    page.cancel();
    more.disabled = false;
    status.textContent = "Connecting…";
    const connection = (stream = gateway.listen(id));
    const on = (name, receive) =>
      connection.addEventListener(name, (event) => {
        if (stream === connection) receive(event);
      });
    on("snapshot", (event) => {
      lines.clear();
      display(JSON.parse(event.data));
      status.textContent = "Live · Waiting for captures";
    });
    on("capture", (event) => {
      const entry = JSON.parse(event.data);
      lines.set(entry.id, entry);
      const ids = [...lines.keys()].sort((a, b) => b - a);
      for (const old of ids.slice(limit)) lines.delete(old);
      if (ids.length >= limit) cursor = ids[limit - 1];
      status.textContent = "Live · Received " + stamp(entry.receivedAt);
      renderCaptures(lines, cursor);
    });
    on("denied", denied);
    on("error", () => {
      status.textContent = "Disconnected · Reconnecting…";
      void probe.run((signal) => gateway.session(signal), undefined, fail);
    });
  }
  section.ontoggle = () => (section.open ? open() : stop());
  toggle.onclick = () => pause(!paused);
  more.onclick = older;
  return { select, open, stop };
}
