import { $ } from "../dom.js";
import { stamp } from "./facts.js";
import { renderCaptures } from "./capture-view.js";

export function bindCaptures({ gateway, scope, fail, denied }) {
  const section = $("i2c-section"),
    more = $("i2c-more"),
    toggle = $("i2c-pause"),
    status = $("i2c-status");
  const lines = new Map();
  const read = scope.operation();
  let stream, reporter, limit, cursor, paused;
  function stop() {
    read.cancel();
    stream?.close();
    stream = undefined;
    more.disabled = false;
  }
  function display({ logs, nextCursor }) {
    for (const row of logs) lines.set(row.id, row);
    cursor = nextCursor;
    renderCaptures(lines, cursor);
  }
  function select(id, count) {
    stop();
    reporter = id;
    limit = count;
    section.open = paused = false;
    toggle.textContent = "Pause";
    lines.clear();
    display({ logs: [], nextCursor: null });
  }
  function pause() {
    stop();
    paused = true;
    toggle.textContent = "Resume";
    status.textContent = "Paused";
  }
  function capture(entry) {
    lines.set(entry.id, entry);
    const ids = [...lines.keys()].sort((a, b) => b - a);
    for (const id of ids.slice(limit)) lines.delete(id);
    if (ids.length >= limit) cursor = ids[limit - 1];
    status.textContent = "Live · Received " + stamp(entry.receivedAt);
    renderCaptures(lines, cursor);
  }
  function open() {
    if (
      stream ||
      paused ||
      !reporter ||
      !section.open ||
      $("devices-panel").hidden ||
      !$("device-editor").getClientRects().length
    )
      return;
    stop();
    status.textContent = "Connecting…";
    const source = gateway.listen(reporter);
    stream = source;
    const listen = (event, handle) =>
      source.addEventListener(event, (message) => {
        if (source === stream) handle(message);
      });
    listen("snapshot", (message) => {
      lines.clear();
      display(JSON.parse(message.data));
      status.textContent = "Live · Waiting for captures";
    });
    listen("capture", (message) => capture(JSON.parse(message.data)));
    listen("denied", denied);
    listen("error", () => {
      status.textContent = "Disconnected · Reconnecting…";
      void read.run(gateway.session, undefined, fail);
    });
  }
  section.ontoggle = () => (section.open ? open() : stop());
  toggle.onclick = () => {
    if (!paused) return pause();
    paused = false;
    toggle.textContent = "Pause";
    open();
  };
  more.onclick = () => {
    if (!reporter || cursor === null || more.disabled) return;
    pause();
    more.disabled = true;
    return read.run(
      (signal) => gateway.earlier(reporter, cursor, signal),
      display,
      fail,
      () => (more.disabled = false),
    );
  };
  return { select, open, stop };
}
