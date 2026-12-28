import { $, element } from "../dom.js";
import { stamp } from "./facts.js";

export function bindHistory({ gateway, scope, fail }) {
  const read = scope.operation();
  const section = $("health-logs"),
    rows = $("log-rows"),
    more = $("more"),
    loading = $("logs-loading");
  let id, limit, loaded, older, cursor;
  function select(device, count) {
    read.cancel();
    id = device;
    limit = count;
    loaded = older = section.open = more.disabled = false;
    cursor = null;
    loading.hidden = $("no-logs").hidden = more.hidden = true;
    rows.replaceChildren();
  }
  function load(append = false) {
    if (!id || !section.open) return;
    more.disabled = true;
    loading.hidden = loaded;
    return read.run(
      (signal) => gateway.history(id, limit, append ? cursor : null, signal),
      ({ logs, nextCursor }) => {
        loaded = true;
        older = append;
        if (!append) rows.replaceChildren();
        for (const { heartbeat, receivedAt } of logs) {
          const row = rows.insertRow();
          row.insertCell().textContent = stamp(receivedAt);
          row.insertCell().append(element("span", heartbeat.status, "status " + heartbeat.status));
          row.insertCell().textContent = Math.round(heartbeat.freeHeapBytes / 1024) + " KB";
          row.insertCell().textContent = heartbeat.message || "—";
        }
        cursor = nextCursor;
        more.hidden = cursor === null;
        $("no-logs").hidden = rows.children.length > 0;
      },
      fail,
      () => {
        loading.hidden = true;
        more.disabled = false;
      },
    );
  }
  more.onclick = () => {
    if (cursor !== null && !more.disabled) void load(true);
  };
  section.ontoggle = () => {
    if (!loaded && !more.disabled) void load();
  };
  return {
    select,
    refresh(force) {
      if (force || (!older && !more.disabled)) return load();
    },
  };
}
