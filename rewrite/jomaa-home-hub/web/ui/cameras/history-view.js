import { $, element } from "../dom.js";
function showHistoryItems(items, playClip) {
  const list = $("activity-list");
  const active = document.activeElement;
  const focused = active?.closest("[data-activity]")?.dataset;
  const control = active?.tagName.toLowerCase();
  list.replaceChildren();
  for (const item of items) {
    const row = element("li", undefined, "activity-item");
    if (item.snapshot) {
      const image = element("img", undefined, "activity-image");
      image.src = item.snapshot;
      image.alt = `${item.label} at ${new Date(item.start * 1000).toLocaleString()}`;
      image.loading = "lazy";
      image.addEventListener("error", () => {
        image.hidden = true;
      });
      row.append(image);
    }
    const info = element("div", undefined, "activity-info");
    info.append(element("h3", item.label));
    const timestamp = new Date(item.start * 1000);
    const fullTime = timestamp.toLocaleString();
    const date = element("time");
    date.dateTime = timestamp.toISOString();
    date.title = fullTime;
    date.append(element("span", timestamp.toLocaleDateString()), element("span", timestamp.toLocaleTimeString()));
    info.append(date);
    if (item.end === null) info.append(element("p", "In progress", "muted"));
    const actions = element("div", undefined, "activity-actions");
    if (item.clip) {
      const button = element("button", `Play ${Math.ceil(item.clipSeconds)}s`);
      button.type = "button";
      button.setAttribute("aria-label", `Play ${Math.ceil(item.clipSeconds)}s ${item.label} recording`);
      button.addEventListener("click", () => playClip(item.id, item.kind));
      actions.append(button);
    }
    if (item.snapshot) {
      const link = element("a", "Snapshot");
      link.href = item.snapshot;
      link.target = "_blank";
      link.rel = "noopener";
      actions.append(link);
    }
    row.dataset.activity = item.id;
    row.dataset.kind = item.kind;
    row.append(info, actions);
    list.append(row);
  }
  if (focused) {
    for (const row of list.children) {
      if (row.dataset.activity === focused.activity && row.dataset.kind === focused.kind)
        row.querySelector(control)?.focus({ preventScroll: true });
    }
  }
}

function historyNotice(history, visibleCount, recordingError) {
  if (recordingError !== null) return recordingError;
  if (history.error !== null) return history.error;
  if (history.result === null) return history.loading ? "Loading activity…" : "";
  if (history.result.state === "unconfigured") return "Connect this camera to see motion and recordings.";
  if (history.result.state === "disabled") return "Motion detection and recording are disabled for this camera.";
  if (history.result.items.length === 0) return "No recorded activity in this time window.";
  return visibleCount > 0
    ? "Motion and detected objects. Clips show retained footage; snapshots may expire."
    : "No matching activity in this page.";
}

export class HistoryView {
  #optionsSignature;
  #historySignature;
  #playClip;
  constructor(playClip) {
    this.#playClip = playClip;
  }
  render(inventory, history, kind, recordingError) {
    const cameras = inventory?.cameras ?? [];
    const enabled = Boolean(inventory?.monitoring?.enabled && history.cameraId !== null);
    $("history-section").hidden = !enabled;
    $("history-jump").hidden = !enabled;
    const select = $("history-camera");
    const length = $("recording-length");
    const maximum = inventory?.monitoring?.maxClipSeconds;
    if (maximum !== undefined && length.max !== String(maximum)) {
      length.max = maximum;
      length.value = maximum;
    }
    const signature = JSON.stringify(cameras.map(({ id, name }) => [id, name]));
    if (signature !== this.#optionsSignature) {
      this.#optionsSignature = signature;
      select.replaceChildren();
      for (const { id, name } of cameras) {
        const option = element("option", name);
        option.value = id;
        select.append(option);
      }
    }
    select.value = history.cameraId ?? "";
    $("history-kind").value = kind;
    const loading = history.loading && history.result === null;
    $("history-loading").hidden = !loading;
    $("activity-list").hidden = loading;
    $("history-older").disabled = loading;
    $("history-latest").disabled = loading;
    $("history-older").hidden = history.result?.state !== "ready" || !(history.result.before > 0);
    $("history-latest").hidden = history.before === null;
    const items = history.result?.items.filter((item) => kind === "all" || item.kind === kind) ?? [];
    const itemsSignature = JSON.stringify(items);
    if (itemsSignature !== this.#historySignature) {
      this.#historySignature = itemsSignature;
      showHistoryItems(items, this.#playClip);
    }
    $("history-notice").textContent = historyNotice(history, items.length, recordingError);
  }
}
