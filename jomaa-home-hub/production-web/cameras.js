import { $ } from "/home/accounts.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { CameraController } from "/cameras/controller.js";
import { CameraView } from "/cameras/view.js";

const json = createJsonClient();
const camerasPath = "/api/cameras";
const cameraPath = (id) => `${camerasPath}/${encodeURIComponent(id)}`;
const view = new CameraView({
  createPlayer: (video, options) => videojs(video, options),
  playClip: (id, kind) => controller.playClip(id, kind),
});

const controller = new CameraController({
  gateway: {
    readSession: (options) => json.request("/api/session", options),
    readInventory: (options) => json.request(camerasPath, options),
    readHistory: (id, before, options) =>
      json.request(
        cameraPath(id) + "/history" + (before === null ? "" : `?before=${encodeURIComponent(before)}`),
        options,
      ),
    signIn: (body, options) => json.request("/api/login", { ...options, method: "POST", body }),
    signOut: (options) => json.request("/api/logout", { ...options, method: "POST", body: {} }),
    recordingUrl: (id, start, end) => `${cameraPath(id)}/recordings/${start}/${end}/clip.mp4`,
  },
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
