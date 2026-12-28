import { $, element } from "../dom.js";
import { stamp } from "./facts.js";

function captureData({ data, captures, startUs, endUs }) {
  if (data) return data.toUpperCase().match(/../g).join(" ");
  const duration = ((endUs - startUs) / 1e6).toFixed(3);
  return "EMPTY × " + captures + " · " + duration + "s";
}

function captureRow(entry) {
  const { receivedAt, bus, firstSequence, sequence, dropped, data, condensed } = entry;
  const heading = [stamp(receivedAt), "Bus " + bus, "#" + firstSequence + "–" + sequence].join(" · ");
  const row = element("div", undefined, "i2c-entry");
  row.append(element("span", heading, "muted"), element("code", captureData(entry), "i2c-bytes"));
  if (dropped) row.append(element("strong", dropped + " capture units lost", "i2c-gap"));
  if (data && !condensed.startsWith("hex:")) {
    const stored = element("details", undefined, "i2c-encoding");
    stored.append(element("summary", "Stored data"), element("code", condensed));
    row.append(stored);
  }
  return row;
}

export function renderCaptures(log, cursor) {
  $("i2c-empty").hidden = log.size !== 0;
  $("i2c-more").hidden = cursor === null;
  const recent = Array.from(log.values()).sort((left, right) => right.id - left.id);
  $("i2c-live").replaceChildren(...recent.map(captureRow));
}
