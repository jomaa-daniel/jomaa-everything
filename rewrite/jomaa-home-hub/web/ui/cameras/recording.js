import { $, element } from "../dom.js";
export class RecordingView {
  #createPlayer;
  #recording;
  #recordingPlayer;
  constructor(createPlayer) {
    this.#createPlayer = createPlayer;
  }
  render(recording, playback) {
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
