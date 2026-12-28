import { $, element, action } from "../dom.js";

function timeLabel(timestamp) {
  const date = element("time");
  date.title = timestamp.toLocaleString();
  date.dateTime = timestamp.toISOString();
  date.append(element("span", timestamp.toLocaleDateString()), element("span", timestamp.toLocaleTimeString()));
  return date;
}

function activityRow(item, play) {
  const { id, kind, label, clip, snapshot, start, end } = item;
  const row = element("li", undefined, "activity-item");
  Object.assign(row.dataset, { kind, activity: id });
  const timestamp = timeLabel(new Date(1000 * start));
  const info = element("div", undefined, "activity-info");
  const actions = element("div", undefined, "activity-actions");
  info.append(element("h3", label), timestamp);
  if (end === null) info.append(element("p", "In progress", "muted"));
  if (clip) {
    const duration = "Play " + Math.ceil(item.clipSeconds) + "s";
    actions.append(action(duration, duration + " " + label + " recording", "", () => play(id, kind)));
  }
  if (snapshot) {
    const image = element("img", undefined, "activity-image");
    image.loading = "lazy";
    image.alt = label + " at " + timestamp.title;
    image.onerror = () => {
      image.hidden = true;
    };
    image.src = snapshot;
    row.append(image);
    actions.append(Object.assign(element("a", "Snapshot"), { href: snapshot, rel: "noopener", target: "_blank" }));
  }
  row.append(info, actions);
  return row;
}

function drawList(items, play) {
  const list = $("activity-list");
  const focused = document.activeElement;
  const key = focused.closest("[data-activity]")?.dataset;
  let replacement;
  const rows = items.map((item) => {
    const row = activityRow(item, play);
    if (item.id === key?.activity && item.kind === key?.kind) replacement = row.querySelector(focused.localName);
    return row;
  });
  list.replaceChildren(...rows);
  replacement?.focus({ preventScroll: true });
}

function setupOptions(inventory, history) {
  const select = $("history-camera");
  const cameras = inventory?.cameras ?? [];
  const options = select.options;
  if (
    cameras.length !== options.length ||
    cameras.some(({ id, name }, i) => options[i].value !== id || options[i].textContent !== name)
  ) {
    select.replaceChildren(...cameras.map(({ id, name }) => new Option(name, id)));
  }
  select.value = history.cameraId ?? "";
  const length = $("recording-length");
  const maximum = inventory?.monitoring?.maxClipSeconds;
  if (maximum !== undefined && length.max !== String(maximum)) length.max = length.value = String(maximum);
}

const unavailable = {
  unconfigured: "Connect this camera to see motion and recordings.",
  disabled: "Motion detection and recording are disabled for this camera.",
};
function notice({ result, loading }, items) {
  if (!result) return loading ? "Loading activity…" : "";
  if (Object.hasOwn(unavailable, result.state)) return unavailable[result.state];
  if (!result.items.length) return "No recorded activity in this time window.";
  if (!items.length) return "No matching activity in this page.";
  return "Motion and detected objects. Clips show retained footage; snapshots may expire.";
}

export class HistoryView {
  #items;
  constructor(playClip) {
    this.play = playClip;
  }
  render(inventory, history, kind, recordingError) {
    const hidden = !inventory?.monitoring?.enabled || history.cameraId === null;
    $("history-jump").hidden = $("history-section").hidden = hidden;
    setupOptions(inventory, history);
    $("history-kind").value = kind;
    const { result, before } = history;
    const initial = history.loading && !result;
    const latest = $("history-latest"),
      older = $("history-older");
    latest.disabled = older.disabled = $("activity-list").hidden = initial;
    $("history-loading").hidden = !initial;
    latest.hidden = before === null;
    older.hidden = !(result?.state === "ready" && result.before > 0);
    const all = result?.items ?? [];
    const items = kind === "all" ? all : all.filter((item) => item.kind === kind);
    const signature = JSON.stringify(items);
    if (signature !== this.#items) {
      drawList(items, this.play);
      this.#items = signature;
    }
    $("history-notice").textContent = recordingError ?? history.error ?? notice(history, items);
  }
}
