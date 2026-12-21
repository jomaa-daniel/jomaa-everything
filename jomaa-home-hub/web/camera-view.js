import { $, element, notify } from "/home/accounts.js";

function cameraCard(camera, playback, createPlayer) {
  const card = element("article", undefined, "camera-card");
  card.dataset.camera = camera.id;
  const heading = element("div", undefined, "camera-heading");
  const status = element("span", camera.configured ? "Connecting…" : "Not configured", "camera-status");
  status.setAttribute("role", "status");
  heading.append(element("h2", camera.name), status);
  const container = element("div", undefined, "camera-video");
  const video = element("video");
  video.className = "video-js vjs-default-skin";
  video.setAttribute("playsinline", "");
  video.setAttribute("aria-label", `${camera.name} live video`);
  container.append(video);
  const placeholder = element("div", "No stream configured for this camera.", "camera-placeholder");
  container.hidden = !camera.configured;
  placeholder.hidden = camera.configured;
  const actions = element("div", undefined, "camera-actions");
  const retry = element("button", "Reconnect");
  retry.type = "button";
  retry.disabled = !camera.configured;
  retry.setAttribute("aria-label", `Reconnect ${camera.name}`);
  actions.append(retry);
  card.append(heading, container, placeholder, actions);
  $("camera-grid").append(card);
  if (camera.configured) {
    const player = createPlayer(video, {
      controls: true,
      autoplay: playback.autoplay ? "muted" : false,
      muted: playback.muted,
      preload: "none",
      html5: { vhs: { withCredentials: true } },
    });
    let connection = 0;
    let disposed = false;
    const connect = () => {
      if (disposed) return;
      const current = ++connection;
      status.textContent = "Connecting…";
      status.className = "camera-status";
      player.src({ src: camera.stream, type: "application/x-mpegURL" });
      if (playback.autoplay)
        player.play()?.catch(() => {
          if (disposed || current !== connection || player.error()) return;
          status.textContent = "Ready · Press play";
        });
    };
    player.on("playing", () => {
      if (disposed) return;
      status.textContent = "Live";
      status.className = "camera-status live";
    });
    player.on("waiting", () => {
      if (disposed || player.error() || player.paused()) return;
      status.textContent = "Buffering…";
      status.className = "camera-status";
    });
    player.on("pause", () => {
      if (disposed || player.error()) return;
      status.textContent = "Paused";
      status.className = "camera-status";
    });
    player.on("error", () => {
      if (disposed) return;
      status.textContent = "Stream unavailable";
      status.className = "camera-status error";
    });
    retry.addEventListener("click", connect);
    connect();
    return {
      dispose() {
        disposed = true;
        player.dispose();
      },
    };
  }
  return null;
}

function showHistoryItems(items, playClip) {
  const list = $("activity-list");
  const active = document.activeElement;
  const focused = active?.closest("[data-activity]")?.dataset.activity;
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
    row.dataset.activity = `${item.kind}:${item.id}`;
    row.append(info, actions);
    list.append(row);
  }
  if (focused) {
    for (const row of list.children) {
      if (row.dataset.activity === focused) row.querySelector(control)?.focus({ preventScroll: true });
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

/** Renders the camera page and manages the Video.js instances attached to its DOM. */
export class CameraView {
  #createPlayer;
  #playClip;
  #players = [];
  #liveSignature = null;
  #optionsSignature = null;
  #historySignature = null;
  #recording = null;
  #recordingPlayer = null;

  constructor({ createPlayer, playClip }) {
    this.#createPlayer = createPlayer;
    this.#playClip = playClip;
  }

  render({ phase, notice, authBusy, inventory, owner, history, kind, recording, recordingError, playbackAvailable }) {
    const ready = phase === "ready";
    $("page-loading").hidden = phase !== "checking";
    $("content").hidden = !ready;
    $("login-section").hidden = phase !== "signed-out";
    $("login-form").querySelector("button").disabled = authBusy;
    $("logout").hidden = !ready;
    $("logout").disabled = authBusy;
    $("refresh").hidden = !ready && phase !== "unavailable";
    $("refresh").disabled = authBusy;
    $("recording-form").querySelector("button").disabled = !playbackAvailable;
    notify(notice);

    this.#renderLive(inventory, owner);
    this.#renderHistory(inventory, history, kind, recordingError);
    this.#renderRecording(recording, inventory?.playback);
  }

  #renderLive(inventory, owner) {
    const cameras = inventory?.cameras ?? [];
    const playback = inventory?.playback;
    $("setup-help").hidden = !owner || cameras.every((camera) => camera.configured);
    const signature = JSON.stringify([cameras, playback?.autoplay, playback?.muted]);
    if (signature === this.#liveSignature) return;
    for (const player of this.#players) player.dispose();
    this.#players = [];
    this.#liveSignature = signature;
    $("camera-grid").replaceChildren();
    for (const camera of cameras) {
      const player = cameraCard(camera, playback, this.#createPlayer);
      if (player) this.#players.push(player);
    }
  }

  #renderHistory(inventory, history, kind, recordingError) {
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

  #renderRecording(recording, playback) {
    if (this.#recording === recording) return;
    this.#recording = recording;
    const previousPlayer = this.#recordingPlayer;
    this.#recordingPlayer = null;
    previousPlayer?.dispose();
    $("recording-video").replaceChildren();
    $("history-player").hidden = recording === null;
    if (!recording) return;
    const title = `${recording.label} · ${new Date(recording.start * 1000).toLocaleString()}`;
    $("recording-title").textContent = title;
    $("recording-notice").textContent = "Loading recording…";
    const video = element("video");
    video.className = "video-js vjs-default-skin";
    video.setAttribute("playsinline", "");
    video.setAttribute("aria-label", title);
    $("recording-video").append(video);
    const player = this.#createPlayer(video, {
      controls: true,
      autoplay: false,
      muted: playback.muted,
      preload: "metadata",
    });
    this.#recordingPlayer = player;
    player.on("loadedmetadata", () => {
      if (this.#recordingPlayer === player) $("recording-notice").textContent = "";
    });
    player.on("error", () => {
      if (this.#recordingPlayer !== player) return;
      $("recording-notice").textContent =
        "Recording unavailable. It may have expired or this time may have no retained footage.";
    });
    player.src({ src: recording.src, type: "video/mp4" });
    player.play()?.catch(() => {
      if (this.#recordingPlayer === player && !player.error())
        $("recording-notice").textContent = "Press play to start the recording.";
    });
    $("history-player").scrollIntoView({ block: "center" });
  }
}
