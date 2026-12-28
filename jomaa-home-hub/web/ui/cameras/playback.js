import { element } from "../dom.js";

/** A video owns its player until removal. Only the latest play attempt may report a refusal. */
export class Playback {
  #player;
  #attempt;
  constructor(createPlayer, container, label, options) {
    const video = element("video", undefined, "video-js vjs-default-skin");
    video.setAttribute("aria-label", label);
    video.setAttribute("playsinline", "");
    container.replaceChildren(video);
    this.#player = createPlayer(video, { controls: true, ...options });
  }
  on(event, notify) {
    this.#player.on(event, () => {
      if (this.#player) notify(this.#player);
    });
  }
  open(media, blocked) {
    if (!this.#player) return;
    this.#player.src(media);
    if (!blocked) return;
    const attempt = this.#player.play();
    this.#attempt = attempt;
    attempt?.catch(() => {
      if (this.#player && this.#attempt === attempt && !this.#player.error()) blocked();
    });
  }
  dispose() {
    const player = this.#player;
    this.#player = null;
    player?.dispose();
  }
}
