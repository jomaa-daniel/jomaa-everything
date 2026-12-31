import { $ } from "../dom.js";
import { Playback } from "./playback.js";

export class RecordingView {
  #current;
  constructor(createPlayer) {
    this.createPlayer = createPlayer;
  }
  render(recording, settings) {
    if (this.#current?.recording === recording) return;
    this.#current?.clip.dispose();
    this.#current = undefined;
    const region = $("history-player"),
      container = $("recording-video");
    region.hidden = !recording;
    if (!recording) return container.replaceChildren();
    const label = recording.label + " · " + new Date(recording.start * 1000).toLocaleString();
    $("recording-title").textContent = label;
    const show = (text) => ($("recording-notice").textContent = text);
    show("Loading recording…");
    const clip = new Playback(this.createPlayer, container, label, {
      autoplay: false,
      muted: settings.muted,
      preload: "metadata",
    });
    this.#current = { recording, clip };
    clip.on("loadedmetadata", () => show(""));
    clip.on("error", () =>
      show("Recording unavailable. It may have expired or this time may have no retained footage."),
    );
    clip.open({ type: "video/mp4", src: recording.src }, () => show("Press play to start the recording."));
    region.scrollIntoView({ block: "center" });
  }
}
