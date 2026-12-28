import { $ } from "../dom.js";
import { Playback } from "./playback.js";

export class RecordingView {
  #selection;
  #playback;
  constructor(createPlayer) {
    this.createPlayer = createPlayer;
  }
  render(recording, settings) {
    if (this.#selection === recording) return;
    this.#selection = recording;
    const region = $("history-player"),
      container = $("recording-video");
    this.#playback?.dispose();
    this.#playback = null;
    region.hidden = !recording;
    if (!recording) {
      container.replaceChildren();
      return;
    }
    const date = new Date(1000 * recording.start);
    const label = [recording.label, date.toLocaleString()].join(" · ");
    $("recording-title").textContent = label;
    const message = $("recording-notice");
    message.textContent = "Loading recording…";
    const clip = (this.#playback = new Playback(this.createPlayer, container, label, {
      autoplay: false,
      preload: "metadata",
      muted: settings.muted,
    }));
    clip.on("loadedmetadata", () => {
      message.textContent = "";
    });
    clip.on("error", () => {
      message.textContent = "Recording unavailable. It may have expired or this time may have no retained footage.";
    });
    clip.open({ type: "video/mp4", src: recording.src }, () => {
      message.textContent = "Press play to start the recording.";
    });
    region.scrollIntoView({ block: "center" });
  }
}
