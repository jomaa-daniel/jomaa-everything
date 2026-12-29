import { $, bindLogin, mountPage } from "./ui/dom.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { CameraController, activityFilters } from "/cameras/controller.js";
import { CameraView } from "/cameras/view.js";

import { cameraGateway } from "./ui/cameras/gateway.js";
const view = new CameraView({
  createPlayer: (video, options) => videojs(video, options),
  playClip: (item) => controller.playClip(item),
});

const controller = new CameraController({
  gateway: cameraGateway(createJsonClient()),
  clock: { setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window), now: Date.now },
  requests: new RequestScope(),
  render: view.render.bind(view),
});

bindLogin((credentials) => controller.signIn(credentials));
$("recording-form").onsubmit = (event) => {
  event.preventDefault();
  controller.playRange(Date.parse($("recording-start").value) / 1000, $("recording-length").valueAsNumber);
};
$("logout").onclick = () => controller.signOut();
$("refresh").onclick = () => controller.refresh();
$("history-older").onclick = () => controller.older();
$("history-latest").onclick = () => controller.latest();
$("close-recording").onclick = () => controller.closeRecording();
const camera = $("history-camera"),
  kind = $("history-kind");
camera.onchange = () => controller.selectCamera(camera.value);
kind.replaceChildren(...activityFilters.map(({ value, label }) => new Option(label, value)));
kind.onchange = () => controller.setKind(kind.value);
mountPage(
  () => controller.start(),
  () => controller.stop(),
);
