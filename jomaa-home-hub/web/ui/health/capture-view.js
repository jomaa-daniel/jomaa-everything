import { $, element, group } from "../dom.js";
import { stamp } from "./facts.js";

function captureRow(entry) {
  const { receivedAt, bus, firstSequence, sequence, dropped, data, condensed, captures, startUs, endUs } = entry;
  const title = `${stamp(receivedAt)} · Bus ${bus} · #${firstSequence}–${sequence}`;
  const bytes = data
    ? data.toUpperCase().match(/../g).join(" ")
    : `EMPTY × ${captures} · ${((endUs - startUs) / 1e6).toFixed(3)}s`;
  const row = group("div", "i2c-entry", element("span", title, "muted"), element("code", bytes, "i2c-bytes"));
  if (dropped) row.append(element("strong", dropped + " capture units lost", "i2c-gap"));
  if (data && !condensed.startsWith("hex:"))
    row.append(group("details", "i2c-encoding", element("summary", "Stored data"), element("code", condensed)));
  return row;
}
export function renderCaptures(log, cursor) {
  const rows = Array.from(log.values()).sort((a, b) => b.id - a.id);
  $("i2c-empty").hidden = !!rows.length;
  $("i2c-more").hidden = cursor === null;
  $("i2c-live").replaceChildren(...rows.map(captureRow));
}
