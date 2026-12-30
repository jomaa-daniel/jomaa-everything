import assert from "node:assert/strict";
import test from "node:test";
import { CameraController } from "./camera-controller.js";
import { RequestScope } from "./request-scope.js";
import { LiveGrid } from "./ui/cameras/live-grid.js";
import { RecordingView } from "./ui/cameras/recording.js";

function inventory(id) {
  return {
    node: { id, name: id },
    cameras: ["entry", "yard"].map((id) => ({
      id,
      name: id,
      configured: true,
      stream: `/api/cameras/${id}/hls/index.m3u8`,
    })),
    monitoring: { enabled: true, maxClipSeconds: 30 },
    playback: { autoplay: true, muted: true, refreshSeconds: 10 },
  };
}

test("reassignment drops the previous home's recording, selection, cursor and pending history", async (t) => {
  let home = "first",
    state;
  const reads = [];
  const gateway = {
    readSession: async () => ({ owner: false, scopes: ["cameras"] }),
    readInventory: async () => inventory(home),
    readHistory(camera, before, { signal }) {
      const pending = Promise.withResolvers();
      reads.push({ camera, before, signal, ...pending });
      return pending.promise;
    },
  };
  const controller = new CameraController({
    gateway,
    requests: new RequestScope(),
    clock: globalThis,
    render: (next) => {
      state = next;
    },
  });
  t.after(() => controller.stop());
  await controller.start();
  const selected = controller.selectCamera("yard");
  const clip = {
    camera: "yard",
    kind: "motion",
    label: "Motion",
    start: 10,
    clip: "/api/cameras/yard/recordings/10/20/clip.mp4",
  };
  const page = { state: "ready", items: [clip], before: 9 };
  reads.at(-1).resolve(page);
  await selected;
  controller.setKind("motion");
  controller.playClip(clip);
  assert.equal(state.recording.src, clip.clip);
  const older = controller.older();
  const pending = reads.at(-1);
  assert.equal(pending.before, 9);
  await controller.refresh(false);
  assert.equal(pending.signal.aborted, false);
  assert.equal(state.recording.src, clip.clip);
  home = "second";
  await controller.refresh(false);
  assert.equal(pending.signal.aborted, true);
  assert.equal(state.history.cameraId, "entry");
  assert.equal(state.history.before, null);
  assert.equal(state.kind, "all");
  assert.equal(state.recording, null);
  assert.equal(reads.at(-1).camera, "entry");
  assert.equal(reads.at(-1).before, null);
  pending.resolve(page);
  await older;
  controller.playClip(clip);
  assert.deepEqual(state.activity, []);
  assert.equal(state.recording, null);
  controller.setKind("motion");
  controller.stop();
  home = "third";
  await controller.start();
  assert.equal(state.kind, "all");
});

test("identical live streams are reused only in the same home and late play failures are ignored", async (t) => {
  const elements = new Map();
  function element() {
    return {
      dataset: {},
      children: [],
      setAttribute() {},
      addEventListener() {},
      append() {},
      replaceChildren() {},
      insertBefore() {},
      remove() {},
      scrollIntoView() {},
    };
  }
  globalThis.document = {
    createElement: element,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
  };
  t.after(() => delete globalThis.document);
  const players = [];
  function createPlayer() {
    const attempt = Promise.withResolvers();
    const player = {
      src() {},
      on() {},
      play: () => attempt.promise,
      dispose() {
        this.disposed = true;
      },
      fail: () => attempt.reject(new Error("Playback stopped")),
    };
    players.push(player);
    return player;
  }
  const live = new LiveGrid(createPlayer);
  const recording = new RecordingView(createPlayer);
  const first = inventory("first");
  live.render(first, false);
  live.render(inventory("first"), false);
  assert.equal(players.length, 2);
  recording.render({ src: "/recording.mp4", label: "Recording", start: 10 }, first.playback);
  const previous = players.slice();
  live.render(inventory("second"), false);
  recording.render(null);
  assert.equal(players.length, 5);
  for (const player of previous) {
    assert.ok(player.disposed);
    player.fail();
  }
  await Promise.resolve();
  assert.equal(elements.get("history-player").hidden, true);
  assert.notEqual(elements.get("recording-notice").textContent, "Press play to start the recording.");
});
