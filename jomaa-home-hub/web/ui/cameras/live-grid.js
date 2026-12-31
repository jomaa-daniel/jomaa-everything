import { $, element, group, action } from "../dom.js";
import { Playback } from "./playback.js";

function mountCamera(grid, index, camera, { muted, autoplay }, createPlayer) {
  let stream;
  const status = element("span");
  status.setAttribute("role", "status");
  function show(textContent, style = "") {
    status.textContent = textContent;
    status.className = style ? "camera-status " + style : "camera-status";
  }
  function connect() {
    show("Connecting…");
    stream.open(
      { type: "application/x-mpegURL", src: camera.stream },
      autoplay ? () => show("Ready · Press play") : null,
    );
  }
  const video = element("div", undefined, "camera-video");
  const empty = element("div", "No stream configured for this camera.", "camera-placeholder");
  const retry = action("Reconnect", "Reconnect " + camera.name, "", connect);
  empty.hidden = camera.configured;
  retry.disabled = video.hidden = !camera.configured;
  const card = group(
    "article",
    "camera-card",
    group("div", "camera-heading", element("h2", camera.name), status),
    video,
    empty,
    group("div", "camera-actions", retry),
  );
  card.dataset.camera = camera.id;
  grid.insertBefore(card, grid.children[index] ?? null);
  if (camera.configured) {
    stream = new Playback(createPlayer, video, camera.name + " live video", {
      muted,
      autoplay: autoplay ? "muted" : false,
      preload: "none",
      html5: { vhs: { withCredentials: true } },
    });
    stream.on("playing", () => show("Live", "live"));
    stream.on("waiting", (player) => {
      if (!player.error() && !player.paused()) show("Buffering…");
    });
    stream.on("pause", (player) => {
      if (!player.error()) show("Paused");
    });
    stream.on("error", () => show("Stream unavailable", "error"));
    connect();
  } else show("Not configured");
  return {
    matches: (next, settings) =>
      next.id === camera.id &&
      next.name === camera.name &&
      next.stream === camera.stream &&
      next.configured === camera.configured &&
      settings.autoplay === autoplay &&
      settings.muted === muted,
    remove() {
      stream?.dispose();
      card.remove();
    },
  };
}

export class LiveGrid {
  #tiles = [];
  #home;
  constructor(createPlayer) {
    this.createPlayer = createPlayer;
  }
  render(inventory, owner) {
    const cameras = inventory?.cameras ?? [];
    $("setup-help").hidden = !owner || cameras.every((camera) => camera.configured);
    const home = inventory?.node?.id;
    const keep = home === this.#home ? cameras.length : 0;
    while (this.#tiles.length > keep) this.#tiles.pop().remove();
    this.#home = home;
    for (const [index, camera] of cameras.entries()) {
      const tile = this.#tiles[index];
      if (tile?.matches(camera, inventory.playback)) continue;
      tile?.remove();
      this.#tiles[index] = mountCamera($("camera-grid"), index, camera, inventory.playback, this.createPlayer);
    }
  }
}
