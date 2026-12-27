import { $ } from "/home/accounts.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { CameraController } from "/cameras/controller.js";
import { CameraView } from "/cameras/view.js";

import { cameraGateway } from "./ui/cameras/gateway.js";
const view = new CameraView({
  createPlayer: (video, options) => videojs(video, options),
  playClip: (id, kind) => controller.playClip(id, kind),
});

const controller = new CameraController({
  gateway: cameraGateway(createJsonClient()),
  clock: {
    setTimeout: (callback, delay) => window.setTimeout(callback, delay),
    clearTimeout: (timer) => window.clearTimeout(timer),
    now: Date.now,
  },
  requests: new RequestScope(),
  render: (state) => view.render(state),
});

$("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const username = $("username").value.trim();
  const password = $("password").value;
  $("password").value = "";
  void controller.signIn({ password, ...(username ? { username } : {}) });
});
$("logout").addEventListener("click", () => controller.signOut());
$("refresh").addEventListener("click", () => controller.refresh());
$("history-camera").addEventListener("change", (event) => controller.selectCamera(event.target.value));
$("history-kind").addEventListener("change", (event) => controller.setKind(event.target.value));
$("history-older").addEventListener("click", () => controller.older());
$("history-latest").addEventListener("click", () => controller.latest());
$("close-recording").addEventListener("click", () => controller.closeRecording());
$("recording-form").addEventListener("submit", (event) => {
  event.preventDefault();
  controller.playRange(new Date($("recording-start").value).getTime() / 1000, Number($("recording-length").value));
});
window.addEventListener("pagehide", () => controller.stop());
window.addEventListener("pageshow", () => controller.start());
void controller.start();
