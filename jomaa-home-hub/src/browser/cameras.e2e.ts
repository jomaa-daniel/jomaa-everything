import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { chromium, type Page } from "playwright-core";
import { Accounts } from "../accounts.js";
import { Api } from "../api.js";
import { CameraMonitoring, parseMonitoringConfig } from "../camera-monitoring.js";
import { Cameras, parseCameraConfig } from "../cameras.js";
import { Clicks } from "../clicks.js";
import { Hub } from "../hub.js";
import { silentLog } from "../log.js";
import { catalog } from "../nodes.js";
import { releaseRoot, settings } from "../settings.js";
import { serve } from "../testing.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { captureReviewScreenshots } from "./dom.js";

const directory = mkdtempSync(join(tmpdir(), "camera-browser-"));
const children: ChildProcess[] = [];
after(() => {
  for (const child of children) child.kill();
  rmSync(directory, { recursive: true, force: true });
});
const noMatter: MatterAdmin = {
  ready: false,
  nodes: () => [],
  discover: () => Promise.resolve([]),
  register: () => Promise.reject(new Error("unused")),
  rename: () => Promise.reject(new Error("unused")),
  commission: () => Promise.reject(new Error("unused")),
  setWiFiCredentials: () => Promise.resolve(),
  setThreadDataset: () => Promise.resolve(),
  removeNode: () => Promise.resolve(),
};
async function port(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const result = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
  return result;
}
const browser = await chromium.launch({ channel: "chrome", headless: true }).catch((error: unknown) => {
  for (const child of children) child.kill();
  rmSync(directory, { recursive: true, force: true });
  throw error;
});
after(async () => {
  await browser.close();
});
const root = fileURLToPath(releaseRoot);
const configFile = new URL(settings.cameraConfigFile, releaseRoot);
const native = JSON.parse(readFileSync(configFile, "utf8")) as {
  mediaMtx: { binaryFile: string };
  server: Record<string, unknown>;
};
const binary = join(root, native.mediaMtx.binaryFile);
const install = spawnSync("python3", [join(root, "jomaa-cameras/build.py"), "--server"], { stdio: "inherit" });
assert.equal(install.status, 0);
const rtsp = await port();
const hls = await port();
const metrics = await port();
const runtime = {
  ...native.server,
  rtsp: true,
  rtspAddress: `127.0.0.1:${rtsp}`,
  rtspTransports: ["tcp"],
  hlsAddress: `127.0.0.1:${hls}`,
  metricsAddress: `127.0.0.1:${metrics}`,
  authInternalUsers: [{ user: "any", permissions: [{ action: "publish" }, { action: "read" }, { action: "metrics" }] }],
  pathDefaults: { sourceOnDemand: false },
  paths: { camera1: { source: "publisher" }, camera2: { source: "publisher" } },
};
const runtimeFile = join(directory, "mediamtx.json");
writeFileSync(runtimeFile, JSON.stringify(runtime));
children.push(spawn(binary, [runtimeFile], { stdio: "ignore", cwd: directory }));
for (let attempt = 0; attempt < 100; attempt++) {
  try {
    const response = await fetch(`http://127.0.0.1:${metrics}/metrics`);
    if (response.ok) break;
  } catch {
    /* The fixture server is starting. */
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
}
for (const [id, color] of [
  ["camera1", "red"],
  ["camera2", "blue"],
]) {
  children.push(
    spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-re",
        "-f",
        "lavfi",
        "-i",
        `color=c=${color}:s=320x180:r=10`,
        "-an",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "ultrafast",
        "-tune",
        "zerolatency",
        "-g",
        "10",
        "-f",
        "rtsp",
        "-rtsp_transport",
        "tcp",
        `rtsp://127.0.0.1:${rtsp}/${id}`,
      ],
      { stdio: "ignore" },
    ),
  );
}
for (const id of ["camera1", "camera2"]) {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${hls}/${id}/index.m3u8`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        await response.body?.cancel();
        ready = true;
        break;
      }
    } catch {
      // The fixture publisher is connecting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, `${id} publisher must be ready before testing playback`);
}
const config = parseCameraConfig(readFileSync(configFile, "utf8"));
config.server.hlsAddress = `127.0.0.1:${hls}`;
const environment = Object.fromEntries(
  config.cameras.map((camera) => [camera.sourceEnv, "rtsp://fixture-source/live"]),
);
const clipFile = join(directory, "recording.mp4");
const imageFile = join(directory, "snapshot.jpg");
assert.equal(
  spawnSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=10",
    "-t",
    "2",
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    clipFile,
  ]).status,
  0,
);
assert.equal(
  spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", clipFile, "-frames:v", "1", imageFile]).status,
  0,
);
const clipBytes = readFileSync(clipFile);
const snapshotBytes = readFileSync(imageFile);
const historyTime = Date.now() / 1000 - 300;
const event = {
  id: "fixture-event",
  camera: "camera1",
  label: "person",
  start_time: historyTime,
  end_time: historyTime + 90,
  has_snapshot: true,
  has_clip: true,
};
const historyOrigin = await serve((req, res) => {
  const url = new URL(req.url ?? "/", "http://fixture");
  if (url.pathname === "/api/events")
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(url.searchParams.get("cameras") === "camera1" ? [event] : []));
  else if (url.pathname === "/api/events/fixture-event")
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(event));
  else if (url.pathname === "/api/review/activity/motion")
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify(
          url.searchParams.get("cameras") === "camera1"
            ? [{ camera: "camera1", start_time: historyTime - 120, motion: 80 }]
            : [],
        ),
      );
  else if (url.pathname.endsWith("snapshot.jpg"))
    res.writeHead(200, { "Content-Type": "image/jpeg" }).end(snapshotBytes);
  else if (url.pathname.endsWith("clip.mp4")) {
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), clipBytes.length - 1) : clipBytes.length - 1;
    if (start >= clipBytes.length) {
      res.writeHead(416, { "Content-Range": `bytes */${clipBytes.length}` }).end();
      return;
    }
    res
      .writeHead(range ? 206 : 200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${clipBytes.length}` } : {}),
      })
      .end(clipBytes.subarray(start, end + 1));
  } else res.writeHead(404).end();
});
const monitoringConfig = parseMonitoringConfig(
  readFileSync(new URL(settings.cameraMonitoringConfigFile, releaseRoot), "utf8"),
);
monitoringConfig.origin = historyOrigin;
const monitoring = new CameraMonitoring(monitoringConfig, config, environment);
const accounts = new Accounts(":memory:");
const password = "camera browser test password";
await accounts.join(accounts.createInvite().token, "viewer", password);
accounts.setGrants("viewer", [{ node: catalog.defaultNode, scopes: ["cameras"] }]);
const origin = await serve(
  new Api(new Hub(), noMatter, password, accounts, new Clicks(":memory:"), silentLog, {
    health: null,
    organization: null,
    layoutPath: null,
    secrets: null,
    picos: null,
    cameras: new Cameras(config, environment, fetch, monitoring),
  }).handle,
);

after(() => {
  accounts.close();
});

async function waitForVideo(page: Page, selector: string, ready: number, moving: boolean) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const states = await page.locator(selector).evaluateAll((elements) =>
      elements.map((element) => {
        const video = element as unknown as { currentTime: number; readyState: number };
        return { currentTime: video.currentTime, readyState: video.readyState };
      }),
    );
    if (states.length > 0 && states.every((state) => state.readyState >= ready && (!moving || state.currentTime > 0)))
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Video must become ready: ${selector}`);
}

test("live streams, activity filters and recorded video work with revocable camera access", async () => {
  const page = await browser.newPage({ timezoneId: "America/Detroit" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/cameras");
  await page.locator("#username").fill("viewer");
  await page.locator("#password").fill(password);
  let releaseHistory = () => {};
  const historyReady = new Promise<void>((resolve) => {
    releaseHistory = resolve;
  });
  await page.route(
    "**/api/cameras/*/history",
    async (route) => {
      await historyReady;
      await route.continue();
    },
    { times: 1 },
  );
  const timeSearch = page.locator(".recording-range summary");
  await page.locator("#login-form button").click();
  let loadingPosition: number | undefined;
  try {
    await page.locator("#history-loading").waitFor();
    assert.ok(await page.locator("#activity-list").isHidden());
    loadingPosition = (await timeSearch.boundingBox())?.y;
    assert.ok(loadingPosition !== undefined);
  } finally {
    releaseHistory();
  }
  try {
    await page.locator(".camera-status.live").nth(1).waitFor({ timeout: 60000 });
  } catch (error) {
    await captureReviewScreenshots(page, "cameras-failure");
    throw error;
  }
  await waitForVideo(page, "video.vjs-tech", 2, true);
  assert.equal(await page.locator("video.vjs-tech").count(), 2);
  await page.locator(".activity-item").nth(1).waitFor();
  assert.ok(await page.locator("#history-loading").isHidden());
  assert.equal((await timeSearch.boundingBox())?.y, loadingPosition);
  assert.equal(await page.getByRole("button", { name: "Reconnect Camera 1", exact: true }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Reconnect Camera 2", exact: true }).count(), 1);
  assert.equal(await page.getByRole("img", { name: /^person at /i }).count(), 1);
  assert.ok((await page.getByRole("button", { name: /Fullscreen/ }).count()) >= 2);
  await captureReviewScreenshots(page, "cameras-live");
  await page.setViewportSize({ width: 390, height: 844 });
  const reconnect = page.getByRole("button", { name: "Reconnect Camera 2", exact: true });
  await reconnect.focus();
  const buttonBox = await reconnect.boundingBox();
  assert.ok(buttonBox && buttonBox.y >= 0 && buttonBox.y + buttonBox.height <= 844);
  assert.ok(await page.locator(".command-bar").isHidden());
  await reconnect.click();
  await page.locator(".camera-status.live").nth(1).waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator("#history-kind").selectOption("object");
  assert.equal(await page.locator(".activity-item").count(), 1);
  assert.equal(await page.locator(".activity-item h3").textContent(), "person");
  const activityTimeline = page.getByRole("region", { name: "Activity timeline" });
  assert.equal(await activityTimeline.getByRole("button").count(), 1);
  await activityTimeline.getByRole("button", { name: /^Play person/ }).click();
  await waitForVideo(page, "#history-player video", 1, false);
  const recording = page.locator("#history-player");
  const mediaState = () =>
    recording.locator("video").evaluate((element) => {
      const video = element as unknown as { muted: boolean; currentTime: number };
      return { muted: video.muted, currentTime: video.currentTime };
    });
  const mute = recording.locator(".vjs-mute-control");
  await recording.locator(".video-js").hover();
  assert.ok((await mediaState()).muted);
  await mute.click();
  assert.ok(!(await mediaState()).muted);
  await mute.click();
  assert.ok((await mediaState()).muted);
  const timeline = recording.getByRole("slider", { name: "Progress Bar" });
  await timeline.press("End");
  assert.ok((await mediaState()).currentTime >= 1);
  await waitForVideo(page, "#history-player video", 2, true);
  await captureReviewScreenshots(page, "cameras-recording");
  await page.locator("#close-recording").click();
  assert.ok(await page.locator("#history-player").isHidden());
  await page.locator(".recording-range summary").click();
  const localTime = await page.evaluate((timestamp) => {
    const date = new Date(timestamp * 1000);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }, historyTime);
  await page.locator("#recording-start").fill(localTime);
  await page.locator("#recording-length").fill("10");
  await page.locator("#recording-form button").click();
  await waitForVideo(page, "#history-player video", 2, true);
  assert.match((await page.locator("#recording-title").textContent()) ?? "", /^Recording/);
  await page.locator("#close-recording").click();
  await page.locator("#history-kind").selectOption("motion");
  assert.equal(await page.locator(".activity-item h3").textContent(), "Motion");
  await activityTimeline.getByRole("button", { name: /^Play Motion/ }).click();
  assert.match((await page.locator("#recording-title").textContent()) ?? "", /^Motion/);
  await page.locator("#history-camera").selectOption("camera2");
  await page.locator("#history-notice", { hasText: "No recorded activity" }).waitFor();
  assert.equal(await page.locator(".activity-item").count(), 0);
  await page.locator("#history-camera").selectOption("camera1");
  await page.locator(".activity-item").waitFor();
  await page.locator(".activity-item button").click();

  const firstCamera = page.locator('[data-camera="camera1"]');
  await firstCamera.locator(".video-js").hover();
  const play = firstCamera.locator(".vjs-play-control");
  const cameraState = firstCamera.locator(".camera-status");
  await play.click();
  await page.locator(".camera-status", { hasText: "Paused" }).waitFor();
  await page.locator('[data-camera="camera2"] .camera-status.live').waitFor();
  assert.equal(await page.locator(".camera-status.live").count(), 1);
  await play.click();
  await cameraState.filter({ hasText: "Live" }).waitFor();
  assert.equal((await fetch(origin + "/api/cameras/camera1/hls/index.m3u8")).status, 401);
  accounts.setGrants("viewer", []);
  await page.locator("#refresh").click();
  await page.locator("#login-section").waitFor();
  assert.ok(await page.locator("#content").isHidden());
  assert.ok(await page.locator("#history-player").isHidden());
  assert.equal(await page.locator(".activity-item").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test("phone camera screens keep media controls, menu and recording actions within the viewport", async () => {
  accounts.setGrants("viewer", [{ node: catalog.defaultNode, scopes: ["cameras"] }]);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/cameras");
  await page.locator("#username").fill("viewer");
  await page.locator("#password").fill(password);
  await page.locator("#login-form button").click();
  await page.locator(".activity-item").nth(1).waitFor();
  await waitForVideo(page, "#live-section video.vjs-tech", 2, true);
  const screenshot = async (name: string) => {
    const output = process.env["JOMAA_UI_SCREENSHOTS"];
    if (output) await page.screenshot({ path: join(output, `ui-cameras-phone-${name}.png`) });
  };
  const fits = async () => {
    const dimensions = await page.locator("html").evaluate((element) => {
      const root = element as unknown as { scrollWidth: number; clientWidth: number };
      return { scroll: root.scrollWidth, client: root.clientWidth };
    });
    assert.ok(dimensions.scroll <= dimensions.client, "phone layout must not scroll horizontally");
  };
  await screenshot("live");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits();
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    assert.ok(await page.locator(".hub-nav").isHidden());
    await menu.click();
    assert.equal(await menu.getAttribute("aria-expanded"), "true");
    await page.getByRole("link", { name: "Cameras", exact: true }).waitFor();
    await fits();
    if (width === 390) await screenshot("menu");
    await menu.click();
    await page.locator("#history-jump").click();
    await fits();
    const controls = page.locator(".activity-actions > *");
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
    }
    if (width === 390) await screenshot("activity");
    await page.locator(".activity-item button").first().click();
    await waitForVideo(page, "#history-player video", 2, true);
    await fits();
    for (const control of await page.locator("#history-player .vjs-control-bar .vjs-button:visible").all()) {
      const box = await control.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
    }
    if (width === 390) await screenshot("recording");
    if (width === 390) {
      const fullscreen = page.locator("#history-player .vjs-fullscreen-control");
      await fullscreen.click();
      await page.locator("#history-player .vjs-fullscreen").waitFor();
      const bar = await page.locator("#history-player .vjs-control-bar").boundingBox();
      assert.ok(bar && bar.y >= 0 && bar.y + bar.height <= 844);
      await fullscreen.click();
    }
    await page.locator("#close-recording").click();
  }
  await page.locator(".recording-range summary").click();
  await page.locator("#recording-start").scrollIntoViewIfNeeded();
  await fits();
  const font = await page.locator("#recording-start").evaluate((element) => {
    const node = element as unknown as {
      ownerDocument: { defaultView: { getComputedStyle: (node: unknown) => { fontSize: string } } };
    };
    return node.ownerDocument.defaultView.getComputedStyle(element).fontSize;
  });
  assert.equal(font, "16px");
  await screenshot("time");
  await page.locator("#logout").click();
  await page.locator(".page-status #notice").waitFor();
  assert.ok(await page.locator(".command-bar").isHidden());
  assert.deepEqual(errors, []);
  await page.close();
});
