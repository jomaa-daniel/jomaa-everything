import { $, element, group, action } from "../dom.js";

function activityRow(item, play) {
  const { id, kind, label, start, end, clip, snapshot } = item;
  const timestamp = new Date(start * 1000);
  const time = group(
    "time",
    "",
    element("span", timestamp.toLocaleDateString()),
    element("span", timestamp.toLocaleTimeString()),
  );
  time.dateTime = timestamp.toISOString();
  time.title = timestamp.toLocaleString();
  const info = group("div", "activity-info", element("h3", label), time);
  if (end === null) info.append(element("p", "In progress", "muted"));
  const controls = group("div", "activity-actions");
  const row = group("li", "activity-item", info, controls);
  Object.assign(row.dataset, { kind, activity: id });
  if (clip) {
    const text = "Play " + Math.ceil(item.clipSeconds) + "s";
    controls.append(action(text, text + " " + label + " recording", "", () => play(item)));
  }
  if (snapshot) {
    const image = element("img", undefined, "activity-image");
    image.onerror = () => (image.hidden = true);
    Object.assign(image, { loading: "lazy", alt: label + " at " + time.title, src: snapshot });
    row.prepend(image);
    controls.append(Object.assign(element("a", "Snapshot"), { href: snapshot, rel: "noopener", target: "_blank" }));
  }
  return row;
}

function drawList(items, play) {
  const list = $("activity-list");
  const focus = document.activeElement;
  const selected = focus.closest("[data-activity]")?.dataset;
  list.replaceChildren(...items.map((item) => activityRow(item, play)));
  if (!selected) return;
  const index = items.findIndex((item) => item.id === selected.activity && item.kind === selected.kind);
  list.children[index]?.querySelector(focus.localName)?.focus({ preventScroll: true });
}

function notice({ history, recordingError, activity }) {
  if (recordingError || history.error) return recordingError ?? history.error;
  const { message, result, loading } = history;
  if (!result) return loading ? "Loading activity…" : "";
  if (message) return message;
  if (activity.length) return "Motion and detected objects. Clips show retained footage; snapshots may expire.";
  return result.items.length ? "No matching activity in this page." : "No recorded activity in this time window.";
}

export class HistoryView {
  #result;
  #filter;
  #inventory;
  #play;
  constructor(playClip) {
    this.#play = playClip;
  }
  #options(inventory) {
    if (this.#inventory === inventory) return;
    this.#inventory = inventory;
    const cameras = inventory?.cameras ?? [];
    const field = $("history-camera");
    while (field.length > cameras.length) field.remove(field.length - 1);
    cameras.forEach(({ id, name }, index) => {
      const current = field.options[index];
      if (!current) field.add(new Option(name, id));
      else if (current.value !== id || current.text !== name) current.replaceWith(new Option(name, id));
    });
    const length = $("recording-length");
    const limit = inventory?.monitoring?.maxClipSeconds;
    if (limit !== undefined && length.max !== String(limit)) Object.assign(length, { max: limit, value: limit });
  }
  render(state) {
    const { history, inventory, kind, activity } = state;
    const { cameraId, result, loading, before, next } = history;
    const enabled = inventory?.monitoring?.enabled && cameraId !== null;
    const waiting = loading && !result;
    this.#options(inventory);
    $("history-camera").value = cameraId ?? "";
    $("history-kind").value = kind;
    $("history-section").hidden = $("history-jump").hidden = !enabled;
    Object.assign($("history-latest"), { disabled: waiting, hidden: before === null });
    Object.assign($("history-older"), { disabled: waiting, hidden: !(next > 0) });
    $("history-loading").hidden = !waiting;
    $("activity-list").hidden = waiting;
    $("history-notice").textContent = notice(state);
    if (this.#result === result && this.#filter === kind) return;
    drawList(activity, this.#play);
    this.#result = result;
    this.#filter = kind;
  }
}
