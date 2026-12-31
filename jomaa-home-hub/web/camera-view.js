import { $, notify, bindLogin } from "./ui/dom.js";
import { CameraPhase, activityFilters } from "/cameras/controller.js";
import { LiveGrid } from "./ui/cameras/live-grid.js";
import { HistoryView } from "./ui/cameras/history-view.js";
import { RecordingView } from "./ui/cameras/recording.js";
export class CameraView {
  #live;
  #activity;
  #recording;
  constructor({ createPlayer, playClip }) {
    this.#activity = new HistoryView(playClip);
    this.#live = new LiveGrid(createPlayer);
    this.#recording = new RecordingView(createPlayer);
  }

  bind(controller) {
    bindLogin((credentials) => controller.signIn(credentials));
    $("recording-form").onsubmit = (event) => {
      event.preventDefault();
      const start = Date.parse($("recording-start").value) / 1000;
      controller.playRange(start, $("recording-length").valueAsNumber);
    };
    $("logout").onclick = () => controller.signOut();
    $("refresh").onclick = () => controller.refresh();
    $("history-older").onclick = () => controller.older();
    $("history-latest").onclick = () => controller.latest();
    $("close-recording").onclick = () => controller.closeRecording();
    $("history-camera").onchange = (event) => controller.selectCamera(event.target.value);
    const kind = $("history-kind");
    kind.replaceChildren(...activityFilters.map((filter) => new Option(filter.label, filter.value)));
    kind.onchange = () => controller.setKind(kind.value);
  }
  render(state) {
    const { phase, inventory } = state;
    const ready = phase === CameraPhase.ready;
    const logout = $("logout"),
      refresh = $("refresh");
    Object.assign(logout, { hidden: !ready, disabled: state.authBusy });
    Object.assign(refresh, { hidden: !ready && phase !== CameraPhase.unavailable, disabled: state.authBusy });
    $("login-form").querySelector("button").disabled = state.authBusy;
    $("login-section").hidden = phase !== CameraPhase.signedOut;
    $("page-loading").hidden = phase !== CameraPhase.checking;
    $("content").hidden = !ready;
    $("recording-form").querySelector("button").disabled = !state.playbackAvailable;
    notify(state.notice);
    this.#live.render(inventory, state.owner);
    this.#activity.render(state);
    this.#recording.render(state.recording, inventory?.playback);
  }
}
