import { $, element, action } from "../dom.js";
import { Playback } from "./playback.js";

class LiveCamera {
  #status = element("span", undefined, "camera-status");
  #video = element("div", undefined, "camera-video");
  #stream;
  #autoplay;
  #muted;
  #camera;
  card = element("article", undefined, "camera-card");
  constructor(camera, { autoplay, muted }) {
    this.#camera = camera;
    this.#autoplay = autoplay;
    this.#muted = muted;
    this.card.dataset.camera = camera.id;
    const heading = element("div", undefined, "camera-heading");
    this.#status.setAttribute("role", "status");
    heading.append(element("h2", camera.name), this.#status);
    const empty = element("div", "No stream configured for this camera.", "camera-placeholder");
    const controls = element("div", undefined, "camera-actions");
    const retry = action("Reconnect", "Reconnect " + camera.name, "", () => this.#connect());
    controls.append(retry);
    empty.hidden = camera.configured;
    retry.disabled = this.#video.hidden = !camera.configured;
    this.card.append(heading, this.#video, empty, controls);
    this.#show(camera.configured ? "Connecting…" : "Not configured");
  }
  matches(camera, playback) {
    const previous = this.#camera;
    return (
      previous.id === camera.id &&
      previous.name === camera.name &&
      previous.configured === camera.configured &&
      previous.stream === camera.stream &&
      playback.autoplay === this.#autoplay &&
      playback.muted === this.#muted
    );
  }
  #show(text, style) {
    this.#status.className = style ? "camera-status " + style : "camera-status";
    this.#status.textContent = text;
  }
  mount(createPlayer) {
    if (!this.#camera.configured) return;
    const playback = (this.#stream = new Playback(createPlayer, this.#video, this.#camera.name + " live video", {
      muted: this.#muted,
      autoplay: this.#autoplay ? "muted" : false,
      preload: "none",
      html5: { vhs: { withCredentials: true } },
    }));
    playback.on("playing", () => this.#show("Live", "live"));
    playback.on("waiting", (player) => {
      if (!player.error() && !player.paused()) this.#show("Buffering…");
    });
    playback.on("pause", (player) => {
      if (!player.error()) this.#show("Paused");
    });
    playback.on("error", () => this.#show("Stream unavailable", "error"));
    this.#connect();
  }
  #connect() {
    this.#show("Connecting…");
    this.#stream.open(
      { type: "application/x-mpegURL", src: this.#camera.stream },
      this.#autoplay ? () => this.#show("Ready · Press play") : null,
    );
  }
  remove() {
    this.#stream?.dispose();
    this.card.remove();
  }
}

export class LiveGrid {
  #tiles = [];
  constructor(createPlayer) {
    this.createPlayer = createPlayer;
  }
  render(inventory, owner) {
    const cameras = inventory?.cameras ?? [];
    $("setup-help").hidden = !(owner && cameras.some((camera) => !camera.configured));
    const grid = $("camera-grid");
    const previous = this.#tiles;
    for (let i = cameras.length; i < previous.length; i++) previous[i].remove();
    this.#tiles = cameras.map((camera, index) => {
      const tile = previous[index];
      if (tile?.matches(camera, inventory.playback)) return tile;
      tile?.remove();
      const replacement = new LiveCamera(camera, inventory.playback);
      grid.insertBefore(replacement.card, grid.children[index] ?? null);
      replacement.mount(this.createPlayer);
      return replacement;
    });
  }
}
