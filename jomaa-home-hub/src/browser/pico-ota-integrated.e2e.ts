import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import { openFixture, wifiId } from "./pico-backend-fixture.js";

interface RuntimeResult {
  diagnostics?: string[];
  active: string;
  pending: boolean;
  reset: boolean;
  features: string[];
  installId: string;
  firmware: string;
  nativePwmPin?: number;
  nativeDutyU16?: number;
  percentCurrent?: number;
  nativeI2CPins?: number[];
}
async function runtime(root: string, phase: string): Promise<RuntimeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "python3",
      [fileURLToPath(new URL("jomaa-images/tests/pico_runtime.py", releaseRoot)), "--root", root, "--phase", phase],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "",
      error = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      error += chunk.toString("utf8");
    });
    child.on("error", (cause) => {
      clearTimeout(timer);
      reject(cause);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Firmware simulator failed: ${error}\n${output}`));
        return;
      }
      const result = output.split("\n").findLast((line) => line.startsWith("RESULT:"));
      if (!result) reject(new Error("Firmware simulator returned no result"));
      else
        resolve({
          ...(parseJson(result.slice("RESULT:".length)) as RuntimeResult),
          diagnostics: output.split("\n").filter((line) => line.includes("failed")),
        });
    });
  });
}
async function prepare(fixture: Awaited<ReturnType<typeof openFixture>>) {
  const root = fixture.wifi.files.directory;
  writeFileSync(join(root, "device_config.json"), JSON.stringify(fixture.wifi.firmwareCredentials()));
  writeFileSync(join(root, "health_ca.der"), new X509Certificate(fixture.ca).raw);
  await runtime(root, "install");
  fixture.advanceTime();
  await runtime(root, "run");
  await fixture.page.getByLabel("Pico", { exact: true }).selectOption(`wifi:${wifiId}`);
  await fixture.page.locator("#image-start").waitFor();
  return root;
}
async function queue(fixture: Awaited<ReturnType<typeof openFixture>>, features = ["fan", "mcp9808", "temperature"]) {
  const page = fixture.page;
  assert.equal(
    await page
      .locator(
        '#image-features input[value="ota"], #image-features input[value="health"], #image-features input[value="wifi"]',
      )
      .count(),
    0,
  );
  for (const feature of features) {
    await page.locator(`#image-features input[value="${feature}"]`).check();
  }
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Update over Wi-Fi" }).click();
  await page.locator("#image-status", { hasText: "queued" }).waitFor();
  const run = fixture.store().images.state(wifiId).run;
  assert.ok(run);
  return run;
}

test("Browser updates image functions over HTTPS and actual firmware applies PWM and I²C configuration", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 });
  const root = await prepare(fixture),
    page = fixture.page;
  const credentials = readFileSync(join(root, "device_config.json"), "utf8"),
    notes = readFileSync(join(root, "notes.txt"), "utf8");
  const queued = await queue(fixture);
  fixture.advanceTime();
  const downloaded = await runtime(root, "run");
  assert.equal(downloaded.reset, true);
  assert.equal(downloaded.pending, true);
  assert.equal(fixture.store().images.state(wifiId).run?.status, "booting");
  fixture.advanceTime();
  const booted = await runtime(root, "run");
  assert.equal(booted.pending, false);
  assert.equal(booted.installId, queued.id);
  assert.ok(
    booted.features.includes("fan") && booted.features.includes("mcp9808") && booted.features.includes("temperature"),
  );
  assert.equal(booted.firmware, "jomaa-pico-health/1.8.0");
  await page.locator("#image-status", { hasText: "Image verified" }).waitFor();
  assert.equal(fixture.store().images.state(wifiId).run?.status, "verified");
  await page.locator("#sensor-fields").waitFor();
  await page.getByLabel("Use MCP9808 connection").check();
  await page.locator("#sensor-sda").selectOption("8");
  await page.locator("#sensor-scl").selectOption("9");
  await page.getByLabel("Use PWM connection").check();
  await page.locator("#fan-pwm").selectOption("22");
  await page.getByRole("button", { name: "Save connections", exact: true }).click();
  await page.locator("#apply-status", { hasText: "queued" }).waitFor();
  fixture.advanceTime();
  assert.equal((await runtime(root, "run")).reset, false);
  fixture.advanceTime();
  const configured = await runtime(root, "run");
  assert.equal(configured.nativePwmPin, 22);
  assert.deepEqual(configured.nativeI2CPins, [0, 8, 9]);
  await page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
  assert.equal(fixture.store().configurations.get(wifiId)?.hardwareVerified, true);
  const fan = await page.request.put(fixture.origin + `/api/devices/${wifiId}/fan`, { data: { percentSetting: 50 } });
  assert.equal(fan.status(), 202);
  fixture.advanceTime();
  const controlled = await runtime(root, "run");
  assert.equal(controlled.nativePwmPin, 22);
  assert.equal(controlled.percentCurrent, 50);
  assert.ok(Math.abs((controlled.nativeDutyU16 ?? 0) - 32768) <= 1);
  assert.equal(fixture.store().fan.get(wifiId).percentCurrent, 50);
  assert.equal(readFileSync(join(root, "device_config.json"), "utf8"), credentials);
  assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), notes);
});

test("Raw I2C capture runs concurrently with Wi-Fi and persists native sensor bytes after OTA", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 });
  const root = await prepare(fixture);
  const queued = await queue(fixture, ["i2c"]);
  fixture.advanceTime();
  assert.equal((await runtime(root, "run")).reset, true);
  fixture.advanceTime();
  const booted = await runtime(root, "run");
  assert.equal(booted.installId, queued.id);
  assert.equal(booted.firmware, "jomaa-pico-health/1.8.0");
  assert.equal(booted.pending, false);
  assert.equal(
    fixture.store().images.state(wifiId).run?.status,
    "verified",
    JSON.stringify({ run: fixture.store().images.state(wifiId).run, diagnostics: booted.diagnostics }),
  );
  assert.ok(booted.features.includes("i2c"));
  await fixture.page.locator("#image-status", { hasText: "Image verified" }).waitFor();
  const response = await fixture.page.request.get(fixture.origin + `/api/devices/${wifiId}/i2c`);
  assert.equal(response.status(), 200);
  const result = parseJson(await response.text()) as { logs: { data: string; dropped: number }[] };
  assert.ok(result.logs.some((log) => log.data.includes("480006000102030405") && log.dropped === 0));
});

test("Firmware rejects a corrupt OTA download without replacing the running image or credentials", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 });
  const root = await prepare(fixture),
    credentials = readFileSync(join(root, "device_config.json"), "utf8");
  await queue(fixture);
  fixture.advanceTime();
  const failed = await runtime(root, "corrupt");
  assert.equal(failed.active, ".");
  assert.equal(failed.pending, false);
  assert.equal(fixture.store().images.state(wifiId).run?.status, "failed");
  assert.match(fixture.store().images.state(wifiId).run?.message ?? "", /checksum/);
  await fixture.page.locator("#image-status", { hasText: "Image update failed" }).waitFor();
  assert.equal(readFileSync(join(root, "device_config.json"), "utf8"), credentials);
});

test("An unconfirmed OTA boot rolls back and reports the previous image", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 });
  const root = await prepare(fixture);
  await queue(fixture);
  fixture.advanceTime();
  await runtime(root, "run");
  const pending = await runtime(root, "unconfirmed");
  assert.equal(pending.pending, true);
  assert.equal(pending.reset, true);
  fixture.advanceTime();
  const restored = await runtime(root, "run");
  assert.equal(restored.active, ".");
  assert.equal(restored.pending, false);
  assert.deepEqual(restored.features, ["health", "wifi", "ota"]);
  assert.equal(fixture.store().images.state(wifiId).run?.status, "failed");
  assert.match(fixture.store().images.state(wifiId).run?.message ?? "", /confirm/);
});

test("A failed OTA transport reports its cause and keeps the active image", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 });
  const root = await prepare(fixture);
  const credentials = readFileSync(join(root, "device_config.json"), "utf8");
  await queue(fixture);
  fixture.advanceTime();
  const failed = await runtime(root, "transport-error");
  assert.equal(failed.active, ".");
  assert.equal(failed.pending, false);
  assert.equal(fixture.store().images.state(wifiId).run?.status, "failed");
  assert.match(
    fixture.store().images.state(wifiId).run?.message ?? "",
    /Downloading app\.py at offset 0: OSError: incomplete HTTP write/,
  );
  await fixture.page.locator("#image-status", { hasText: "OSError: incomplete HTTP write" }).waitFor();
  assert.equal(readFileSync(join(root, "device_config.json"), "utf8"), credentials);
});

test("An unconfirmed boot reports its startup error after restoring the previous image", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 });
  const root = await prepare(fixture);
  const credentials = readFileSync(join(root, "device_config.json"), "utf8");
  await queue(fixture);
  fixture.advanceTime();
  await runtime(root, "run");
  fixture.advanceTime();
  const pending = await runtime(root, "startup-error");
  assert.equal(pending.pending, true);
  assert.equal(pending.reset, true);
  fixture.advanceTime();
  const restored = await runtime(root, "run");
  assert.equal(restored.active, ".");
  assert.equal(restored.pending, false);
  assert.match(
    fixture.store().images.state(wifiId).run?.message ?? "",
    /Request modules\/report: OSError: TLS startup connection failed/,
  );
  await fixture.page.locator("#image-status", { hasText: "TLS startup connection failed" }).waitFor();
  assert.equal(readFileSync(join(root, "device_config.json"), "utf8"), credentials);
});

test("Module controls preserve peer tasks and stopped configuration through a package update", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 });
  const root = await prepare(fixture);
  await queue(fixture, ["i2c", "fan"]);
  fixture.advanceTime();
  assert.equal((await runtime(root, "run")).reset, true);
  fixture.advanceTime();
  const booted = await runtime(root, "run");
  assert.ok(booted.features.includes("fan"));
  assert.ok(
    fixture.store().configurations.get(wifiId)?.features.includes("fan"),
    "Configuration did not report the newly installed fan: " + JSON.stringify(booted.diagnostics),
  );
  await fixture.page.locator("#image-status", { hasText: "Image verified" }).waitFor();
  await fixture.page.getByLabel("Use PWM connection").check();
  await fixture.page.getByRole("button", { name: "Save connections", exact: true }).click();
  fixture.advanceTime();
  const serving = runtime(root, "serve");
  try {
    await fixture.page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
    interface State {
      id: string;
      instanceId: string | null;
      enabled: boolean;
      state: string;
      config: Record<string, unknown>;
    }
    interface Report {
      bootId: string;
      modules: State[];
    }
    const read = async () => {
      const response = await fixture.page.request.get(fixture.origin + `/api/devices/${wifiId}/modules`);
      assert.equal(response.status(), 200);
      return (parseJson(await response.text()) as { report: Report }).report;
    };
    const wait = async (predicate: (report: Report) => boolean) => {
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const report = await read();
        if (predicate(report)) return report;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("Module command did not reach its target");
    };
    const baseline = await wait((report) => report.modules.find((item) => item.id === "fan")?.state === "running");
    const peers = baseline.modules.filter((item) => item.id !== "fan");
    const unchanged = (report: Report) => {
      assert.equal(report.bootId, baseline.bootId);
      for (const peer of peers)
        assert.equal(report.modules.find((item) => item.id === peer.id)?.instanceId, peer.instanceId);
    };
    const fan = fixture.page.locator('.module-card[data-module="fan"]');
    await fan.getByRole("button", { name: "Restart PWM fan control", exact: true }).click();
    const restarted = await wait(
      (report) =>
        report.modules.find((item) => item.id === "fan")?.instanceId !==
          baseline.modules.find((item) => item.id === "fan")?.instanceId &&
        report.modules.find((item) => item.id === "fan")?.state === "running",
    );
    unchanged(restarted);
    await fan.getByRole("button", { name: "Configure PWM fan control", exact: true }).click();
    await fan.getByLabel("Frequency (Hz)").fill("30000");
    await fan.getByRole("button", { name: "Save PWM fan control configuration", exact: true }).click();
    unchanged(
      await wait((report) => report.modules.find((item) => item.id === "fan")?.config["frequencyHz"] === 30000),
    );
    await fan.getByRole("button", { name: "Stop PWM fan control", exact: true }).click();
    unchanged(await wait((report) => report.modules.find((item) => item.id === "fan")?.enabled === false));
    await fan.getByRole("button", { name: "Update PWM fan control", exact: true }).click();
    await fixture.page.locator("#image-status", { hasText: "verified" }).waitFor();
    const updated = await wait(
      (report) =>
        report.modules.find((item) => item.id === "fan")?.enabled === false &&
        fixture.store().images.state(wifiId).run?.status === "verified" &&
        fixture.store().images.state(wifiId).run?.manifest.module?.id === "fan",
    );
    unchanged(updated);
    assert.equal(updated.modules.find((item) => item.id === "fan")?.config["frequencyHz"], 30000);
    await fan.getByRole("button", { name: "Start PWM fan control", exact: true }).click();
    unchanged(
      await wait(
        (report) =>
          report.modules.find((item) => item.id === "fan")?.enabled === true &&
          report.modules.find((item) => item.id === "fan")?.state === "running",
      ),
    );
    await fan.locator(".module-state").filter({ hasText: "running" }).waitFor();
    await fixture.page
      .locator('.module-card[data-module="fan"] .module-queued')
      .filter({ hasText: /^$/ })
      .waitFor({ state: "attached" });
    const previewDirectory = process.env["PICO_TEST_SCREENSHOT_DIRECTORY"];
    if (previewDirectory) {
      await fixture.page.locator("#module-panel").screenshot({ path: join(previewDirectory, "modules-desktop.png") });
      await fixture.page.setViewportSize({ width: 390, height: 844 });
      await fixture.page.locator("#module-panel").screenshot({ path: join(previewDirectory, "modules-mobile.png") });
    }
    const captures = await fixture.page.request.get(fixture.origin + `/api/devices/${wifiId}/i2c`);
    assert.equal(captures.status(), 200);
    const logs = parseJson(await captures.text()) as { logs: { bootId: string; data: string }[] };
    assert.ok(logs.logs.some((log) => log.bootId === baseline.bootId && log.data.includes("480006000102030405")));
  } finally {
    writeFileSync(join(root, "runtime.stop"), "stop");
    await serving;
  }
});
