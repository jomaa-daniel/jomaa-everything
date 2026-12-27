import { $, element as node } from "../dom.js";
import { stamp } from "./facts.js";
export function renderCaptures(captureLogs, captureCursor) {
  const entries = [...captureLogs.values()].sort((a, b) => b.id - a.id);
  $("i2c-live").replaceChildren();
  for (const entry of entries) {
    const item = node("div", undefined, "i2c-entry");
    item.append(
      node(
        "span",
        `${stamp(entry.receivedAt)} · Bus ${entry.bus} · #${entry.firstSequence}–${entry.sequence}`,
        "muted",
      ),
    );
    item.append(
      node(
        "code",
        entry.data
          ? entry.data.match(/../g).join(" ").toUpperCase()
          : `EMPTY × ${entry.captures} · ${((entry.endUs - entry.startUs) / 1000000).toFixed(3)}s`,
        "i2c-bytes",
      ),
    );
    if (entry.dropped) item.append(node("strong", `${entry.dropped} capture units lost`, "i2c-gap"));
    if (entry.data && !entry.condensed.startsWith("hex:")) {
      const encoding = node("details", undefined, "i2c-encoding");
      encoding.append(node("summary", "Stored data"), node("code", entry.condensed));
      item.append(encoding);
    }
    $("i2c-live").append(item);
  }
  $("i2c-empty").hidden = entries.length > 0;
  $("i2c-more").hidden = captureCursor === null;
}
