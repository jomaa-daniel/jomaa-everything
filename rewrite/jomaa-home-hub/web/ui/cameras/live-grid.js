import { $, element } from "../dom.js";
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

export class LiveGrid {
  #players = [];
  #liveSignature;
  #createPlayer;
  constructor(createPlayer) {
    this.#createPlayer = createPlayer;
  }
  render(inventory, owner) {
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
}
