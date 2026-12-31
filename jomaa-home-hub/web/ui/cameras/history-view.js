import { $, element, group, action } from "../dom.js";

const trackUnits = 1000;
const minimumMarkerUnits = 44;

function drawTimeline(items, records, play) {
  const section = $("history-timeline");
  const chart = $("timeline-chart");
  const focused = document.activeElement.dataset.timelineEvent;
  section.hidden = !items.length;
  chart.replaceChildren();
  if (!items.length) return;

  const endOf = ({ start, end }) => (Number.isFinite(end) ? Math.max(start, end) : start);
  const start = Math.min(...records.map((item) => item.start));
  const end = Math.max(...records.map(endOf));
  chart.style.minInlineSize = `${trackUnits}px`;
  const scale = (time) => ((time - start) / Math.max(1, end - start)) * trackUnits;
  const tracks = [];
  const axis = group(
    "div",
    "timeline-axis",
    ...[start, (start + end) / 2, end].map((value) => {
      const time = new Date(value * 1000);
      return Object.assign(element("time", time.toLocaleString()), { dateTime: time.toISOString() });
    }),
  );
  chart.append(axis);

  const sorted = [...items].sort((first, second) => first.start - second.start);
  for (const item of sorted) {
    const left = Math.min(scale(item.start), trackUnits - minimumMarkerUnits);
    const right = Math.max(scale(endOf(item)), left + minimumMarkerUnits);
    let track = tracks.find((candidate) => candidate.right <= left);
    if (!track) {
      track = { node: element("div", undefined, "timeline-track"), right: 0 };
      tracks.push(track);
      chart.append(track.node);
    }
    track.right = right;
    const timestamp = new Date(item.start * 1000).toLocaleString();
    const label = item.label + " · " + timestamp;
    const marker = action(item.label, item.clip ? "Play " + label : label, "timeline-marker", () => play(item));
    marker.title = label;
    marker.disabled = !item.clip;
    marker.dataset.kind = item.kind;
    marker.dataset.timelineEvent = item.id;
    marker.style.insetInlineStart = `${(100 * left) / trackUnits}%`;
    marker.style.inlineSize = `${(100 * (right - left)) / trackUnits}%`;
    track.node.append(marker);
    if (focused === item.id) marker.focus({ preventScroll: true });
  }
}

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
    drawTimeline(activity, result?.items ?? [], this.#play);
    drawList(activity, this.#play);
    this.#result = result;
    this.#filter = kind;
  }
}
