import { labeled } from "../dom.js";

export class Playback {
  #player;
  #attempt;
  constructor(createPlayer, container, label, options) {
    const video = labeled("video", label, { className: "video-js vjs-default-skin", playsInline: true });
    container.replaceChildren(video);
    this.#player = createPlayer(video, { controls: true, ...options });
  }
  on(event, notify) {
    const player = this.#player;
    player.on(event, () => {
      if (this.#player === player) notify(player);
    });
  }
  open(media, blocked) {
    const player = this.#player;
    if (!player) return;
    player.src(media);
    this.#attempt = blocked ? player.play() : undefined;
    const playing = this.#attempt;
    playing?.catch(() => {
      if (playing === this.#attempt && !player.error()) blocked();
    });
  }
  dispose() {
    const player = this.#player;
    this.#player = this.#attempt = undefined;
    player?.dispose();
  }
}
