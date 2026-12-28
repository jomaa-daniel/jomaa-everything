import { $ } from "./ui/dom.js";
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
  clock: { setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window), now: Date.now },
  requests: new RequestScope(),
  render: view.render.bind(view),
});

function submit(form, handle) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    handle();
  });
}
submit($("login-form"), () => {
  const credentials = { password: $("password").value };
  $("password").value = "";
  const username = $("username").value.trim();
  if (username) credentials.username = username;
  void controller.signIn(credentials);
});
submit($("recording-form"), () => {
  const start = Date.parse($("recording-start").value);
  controller.playRange(start / 1000, $("recording-length").valueAsNumber);
});
$("logout").onclick = () => controller.signOut();
$("refresh").onclick = () => controller.refresh();
$("history-older").onclick = () => controller.older();
$("history-latest").onclick = () => controller.latest();
$("close-recording").onclick = () => controller.closeRecording();
const camera = $("history-camera"),
  kind = $("history-kind");
camera.onchange = () => controller.selectCamera(camera.value);
kind.onchange = () => controller.setKind(kind.value);
window.addEventListener("pagehide", () => controller.stop());
window.addEventListener("pageshow", () => controller.start());
void controller.start();
