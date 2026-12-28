import { $, notify } from "/home/accounts.js";
import { CameraPhase } from "/cameras/controller.js";
import { LiveGrid } from "./ui/cameras/live-grid.js";
import { HistoryView } from "./ui/cameras/history-view.js";
import { RecordingView } from "./ui/cameras/recording.js";
export class CameraView {
  #live;
  #activity;
  #recording;
  constructor({ createPlayer, playClip }) {
    this.#live = new LiveGrid(createPlayer);
    this.#activity = new HistoryView(playClip);
    this.#recording = new RecordingView(createPlayer);
  }
  render(state) {
    const { phase, authBusy, playbackAvailable, inventory, owner, recording, notice } = state;
    const ready = phase === CameraPhase.ready;
    $("page-loading").hidden = phase !== CameraPhase.checking;
    $("content").hidden = $("logout").hidden = !ready;
    $("login-section").hidden = phase !== CameraPhase.signedOut;
    $("refresh").hidden = !ready && phase !== CameraPhase.unavailable;
    $("login-form").querySelector("button").disabled = $("logout").disabled = $("refresh").disabled = authBusy;
    $("recording-form").querySelector("button").disabled = !playbackAvailable;
    notify(notice);
    this.#live.render(inventory, owner);
    this.#activity.render(state);
    this.#recording.render(recording, inventory?.playback);
  }
}
