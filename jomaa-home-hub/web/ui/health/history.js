import { $, element } from "../dom.js";
import { stamp } from "./facts.js";

function logRow({ heartbeat, receivedAt }) {
  const row = element("tr");
  row.insertCell().textContent = stamp(receivedAt);
  row.insertCell().append(element("span", heartbeat.status, "status " + heartbeat.status));
  row.insertCell().textContent = Math.round(heartbeat.freeHeapBytes / 1024) + " KB";
  row.insertCell().textContent = heartbeat.message || "—";
  return row;
}

export function bindHistory({ gateway, scope, fail }) {
  const read = scope.operation();
  const section = $("health-logs"),
    rows = $("log-rows"),
    more = $("more"),
    loading = $("logs-loading"),
    empty = $("no-logs");
  let id, limit, page;
  function select(device, count) {
    read.cancel();
    id = device;
    limit = count;
    page = undefined;
    section.open = more.disabled = false;
    loading.hidden = empty.hidden = more.hidden = true;
    rows.replaceChildren();
  }
  function load(before = null) {
    if (!id || !section.open) return;
    more.disabled = true;
    loading.hidden = !!page;
    return read.run(
      (signal) => gateway.history(id, limit, before, signal),
      ({ logs, nextCursor }) => {
        if (before === null) rows.replaceChildren();
        rows.append(...logs.map(logRow));
        page = { before, nextCursor };
        more.hidden = nextCursor === null;
        empty.hidden = !!rows.childElementCount;
      },
      fail,
      () => {
        loading.hidden = true;
        more.disabled = false;
      },
    );
  }
  section.ontoggle = () => {
    if (!page && !more.disabled) void load();
  };
  more.onclick = () => {
    if (page && page.nextCursor !== null && !more.disabled) void load(page.nextCursor);
  };
  return {
    select,
    refresh(force) {
      if (force || (!more.disabled && (!page || page.before === null))) return load();
    },
  };
}
