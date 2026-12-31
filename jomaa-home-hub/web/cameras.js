import { mountPage } from "./ui/dom.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { CameraController } from "/cameras/controller.js";
import { CameraView } from "/cameras/view.js";

import { cameraGateway } from "./ui/cameras/gateway.js";
const view = new CameraView({
  createPlayer: (video, options) => videojs(video, options),
  playClip: (item) => controller.playClip(item),
});

const clock = {
  now: Date.now,
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: (timer) => window.clearTimeout(timer),
};
const controller = new CameraController({
  gateway: cameraGateway(createJsonClient()),
  clock,
  requests: new RequestScope(),
  render: view.render.bind(view),
});

view.bind(controller);
mountPage(
  () => controller.start(),
  () => controller.stop(),
);
