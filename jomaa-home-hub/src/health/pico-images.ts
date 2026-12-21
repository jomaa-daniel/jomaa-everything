import type { ModuleReport } from "./pico-modules.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile } from "../picos.js";
import { requiredImageFeatures, picoWiring, wiringCatalog, wiringFeatures, type PicoWiring } from "../pico-wiring.js";
import { releaseRoot } from "../settings.js";
import { HealthError, type ManagedDevice } from "./store.js";

interface ImageSettings {
  chunkBytes: number;
  maxFileBytes: number;
  maxBundleBytes: number;
  maxFiles: number;
  verificationSeconds: number;
  historyLimit: number;
}
export interface ImageManifest {
  module?: { id: string; version: string; config: Record<string, unknown> };
  id: string;
  features: string[];
  totalBytes: number;
  files: { name: string; size: number; sha256: string }[];
}
export interface PicoImageRun {
  id: string;
  deviceId: string;
  features: string[];
  wiring: PicoWiring;
  status: "queued" | "downloading" | "booting" | "verified" | "failed";
  createdAt: number;
  updatedAt: number;
  message: string;
  downloadedBytes: number;
  baselineInstallId: string;
  baselineBootId: string;
  manifest: ImageManifest;
  startupVerified: boolean;
}
interface DeviceImageReport {
  protocol: number;
  sequence: number;
  installId: string;
  bootId: string;
  features: string[];
  phase: string;
}
const imageProtocol = 1;
const active = (run: PicoImageRun) => ["queued", "downloading", "booting"].includes(run.status);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const forbidden = new Set([
  "main.py",
  "image_boot.py",
  "image_boot.json",
  "ota_boot_settings.json",
  "device_config.json",
  "wifi_config.json",
]);
function settings() {
  const f = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "imaging settings");
  const ota = new Fields(f.value("ota"), "OTA settings");
  const integer = (key: string) => {
    const value = ota.int(key);
    if (value === null || value < 1) throw new Error("Invalid OTA setting " + key);
    return value;
  };
  return {
    command: f.list("command").filter((value): value is string => typeof value === "string"),
    timeout: f.int("commandTimeoutSeconds") ?? 0,
    outputBytes: f.int("maxOutputBytes") ?? 0,
    ota: {
      chunkBytes: integer("chunkBytes"),
      maxFileBytes: integer("maxFileBytes"),
      maxBundleBytes: integer("maxBundleBytes"),
      maxFiles: integer("maxFiles"),
      verificationSeconds: integer("verificationSeconds"),
      historyLimit: integer("historyLimit"),
    } satisfies ImageSettings,
  };
}
function imageFeatures(value: readonly unknown[], includeSystem = false, requireSystem = true): string[] {
  const catalog = wiringCatalog().features;
  if (
    (!includeSystem && !value.length) ||
    value.some((id) => typeof id !== "string" || !catalog.some((feature) => feature.id === id)) ||
    new Set(value).size !== value.length
  )
    throw new HealthError(400, "Select supported image functions without duplicates");
  const features = catalog
    .filter(
      (feature) =>
        value.includes(feature.id) || (includeSystem && requiredImageFeatures.some((id) => feature.id === id)),
    )
    .map((feature) => feature.id);
  if (requireSystem && !requiredImageFeatures.every((id) => features.includes(id)))
    throw new HealthError(400, "Wireless images require health, Wi-Fi and OTA support");
  if (
    requireSystem &&
    catalog.some((feature) => features.includes(feature.id) && !feature.requires.every((id) => features.includes(id)))
  )
    throw new HealthError(400, "Select required image functions");
  return features;
}
async function build(id: string, transport: string, features: string[], wiring: PicoWiring, module: string | null) {
  const config = settings(),
    [program, ...args] = config.command;
  if (!program) throw new Error("Image builder is unavailable");
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(program, [...args, "bundle", "--image-id", id, "--transport", transport], {
      cwd: fileURLToPath(releaseRoot),
      stdio: ["pipe", "pipe", "ignore"],
    });
    let text = "",
      bytes = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), config.timeout * 1000);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > config.ota.maxBundleBytes * 2 + config.outputBytes) child.kill("SIGKILL");
      else text += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(text);
      else reject(new Error("Application image preparation failed"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ features, wiring, module }));
  });
  const entries = new Fields(parseJson(output), "application bundle").list("files");
  if (!entries.length || entries.length > config.ota.maxFiles) throw new Error("Invalid image file count");
  const files = entries.map((entry) => {
    const f = new Fields(entry, "image file").only("name", "data").required("name", "data");
    const name = f.string("name"),
      hex = f.string("data");
    if (
      !name ||
      !/^[a-zA-Z0-9_]+\.(py|json)$/.test(name) ||
      forbidden.has(name) ||
      !hex ||
      hex.length % 2 ||
      !/^[a-f0-9]+$/.test(hex)
    )
      throw new Error("Invalid application file");
    const data = Buffer.from(hex, "hex");
    if (data.length > config.ota.maxFileBytes) throw new Error("Application file is too large");
    return { name, data };
  });
  if (
    new Set(files.map((file) => file.name)).size !== files.length ||
    files.reduce((sum, file) => sum + file.data.length, 0) > config.ota.maxBundleBytes
  )
    throw new Error("Invalid application bundle size");
  return files;
}

/** Stores trusted application bundles and verifies their authenticated device startup. */
export class PicoImages {
  private readonly preparing = new Set<string>();
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly configuration: (id: string) => { installId: string; transport: string; wiring: PicoWiring } | null,
    private readonly now: () => number,
    private readonly configureWiring: (id: string, wiring: PicoWiring) => unknown,
    private readonly boot: (id: string) => string | null,
    private readonly runtimeInfo: (id: string) => ModuleReport | null,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS pico_image_device (device_id TEXT PRIMARY KEY REFERENCES credentials(id), report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pico_image_run (id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES credentials(id), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pico_image_file (image_id TEXT NOT NULL REFERENCES pico_image_run(id) ON DELETE CASCADE, name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(image_id,name));`);
  }
  private runs(id: string) {
    this.device(id);
    return this.db
      .prepare("SELECT value FROM pico_image_run WHERE device_id=? ORDER BY rowid DESC")
      .all(id)
      .map((row) => parseJson(String(row["value"])) as PicoImageRun);
  }
  private agent(id: string): DeviceImageReport | null {
    const row = this.db.prepare("SELECT report FROM pico_image_device WHERE device_id=?").get(id);
    return row ? (parseJson(String(row["report"])) as DeviceImageReport) : null;
  }
  private save(run: PicoImageRun) {
    run.updatedAt = this.now();
    this.db
      .prepare("INSERT INTO pico_image_run VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value")
      .run(run.id, run.deviceId, JSON.stringify(run));
    return run;
  }
  state(id: string) {
    const runs = this.runs(id);
    for (const run of runs)
      if (active(run) && this.now() - run.createdAt > settings().ota.verificationSeconds * 1000) {
        run.status = "failed";
        run.message = "The Pico did not verify the new image before its deadline";
        this.save(run);
      }
    const agent = this.agent(id),
      config = this.configuration(id);
    return {
      supported: agent !== null && agent.installId === config?.installId && agent.bootId === this.boot(id),
      current: agent,
      run: runs[0] ?? null,
      history: runs.slice(0, settings().ota.historyLimit),
    };
  }
  busy(id: string) {
    return (
      this.preparing.has(id) ||
      this.state(id).history.some(active) ||
      ["downloading", "staged", "booting"].includes(this.agent(id)?.phase ?? "")
    );
  }
  configurationBusy(id: string) {
    return (
      this.preparing.has(id) || this.state(id).history.some((run) => active(run) && run.manifest.module === undefined)
    );
  }
  async start(id: string, value: unknown) {
    const runtime = this.runtimeInfo(id);
    if (!runtime || !runtime.modules.some((module) => module.id === "ota" && module.enabled && module.ready))
      throw new HealthError(
        409,
        "USB image the modular runtime before application updates; the OTA module must be running",
      );
    const device = this.device(id),
      current = this.configuration(id),
      agent = this.agent(id);
    if (!current || !agent || !agent.features.includes("ota") || current.installId !== agent.installId)
      throw new HealthError(409, "Image OTA support over USB before updating this Pico wirelessly");
    if (!["online", "degraded"].includes(device.status)) throw new HealthError(409, "The Pico is offline");
    if (agent.phase !== "ready")
      throw new HealthError(409, "Wait for the Pico to finish confirming or recovering its image");
    if (this.busy(id)) throw new HealthError(409, "An image update is already active");
    const features = imageFeatures(
      new Fields(value, "image request").only("features").required("features").list("features"),
      true,
    );
    const wiring: PicoWiring = {
      sensor: { ...current.wiring.sensor, enabled: features.includes("mcp9808") && current.wiring.sensor.enabled },
      fan: { ...current.wiring.fan, enabled: features.includes("fan") && current.wiring.fan.enabled },
    };
    try {
      picoWiring(wiring, current.transport);
      wiringFeatures(features, wiring);
    } catch (error) {
      throw new HealthError(400, error instanceof Error ? error.message : "Invalid image wiring");
    }
    this.preparing.add(id);
    try {
      const imageId = randomBytes(16).toString("hex"),
        files = await build(imageId, current.transport, features, wiring, null);
      const manifest: ImageManifest = {
        id: imageId,
        features,
        totalBytes: files.reduce((sum, file) => sum + file.data.length, 0),
        files: files.map(({ name, data }) => ({ name, size: data.length, sha256: digest(data) })),
      };
      const now = this.now();
      const run: PicoImageRun = {
        id: imageId,
        deviceId: id,
        features,
        wiring,
        status: "queued",
        createdAt: now,
        updatedAt: now,
        message: "Application image queued for the Pico",
        downloadedBytes: 0,
        baselineInstallId: current.installId,
        baselineBootId: agent.bootId,
        manifest,
        startupVerified: false,
      };
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.save(run);
        for (const file of files)
          this.db.prepare("INSERT INTO pico_image_file VALUES(?,?,?)").run(imageId, file.name, file.data);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      for (const previous of this.runs(id).slice(settings().ota.historyLimit))
        if (!active(previous)) this.db.prepare("DELETE FROM pico_image_run WHERE id=?").run(previous.id);
      return run;
    } finally {
      this.preparing.delete(id);
    }
  }
  configurationForModule(id: string) {
    return this.configuration(id);
  }
  configureModuleWiring(id: string, wiring: PicoWiring) {
    return this.configureWiring(id, wiring);
  }
  async startModule(id: string, module: string, report: ModuleReport) {
    const current = this.configuration(id);
    if (!current || !["online", "degraded"].includes(this.device(id).status))
      throw new HealthError(409, "Wait for the Pico to report its configuration");
    if (this.busy(id)) throw new HealthError(409, "An update is active");
    this.preparing.add(id);
    try {
      const imageId = randomBytes(16).toString("hex");
      const features = imageFeatures([...new Set([...report.modules.map((item) => item.id), module])], true);
      const files = await build(imageId, current.transport, features, current.wiring, module);
      const descriptor = files.find((file) => file.name === "module.json");
      if (!descriptor) throw new Error("Module package is incomplete");
      const data = parseJson(descriptor.data.toString("utf8")) as NonNullable<ImageManifest["module"]>;
      if (data.id !== module || !/^[a-f0-9]{64}$/.test(data.version))
        throw new Error("Invalid module package identity");
      if (module === "i2c") {
        const sensor = report.modules.find((item) => item.id === "mcp9808" && item.enabled && item.config["enabled"]);
        if (sensor) {
          data.config["frequencyHz"] = sensor.config["frequencyHz"];
          data.config["timeoutUs"] = sensor.config["timeoutUs"];
          descriptor.data = Buffer.from(JSON.stringify(data));
        }
      }
      const manifest: ImageManifest = {
        id: imageId,
        module: data,
        features: report.modules.map((item) => item.id),
        totalBytes: files.reduce((sum, file) => sum + file.data.length, 0),
        files: files.map(({ name, data }) => ({ name, size: data.length, sha256: digest(data) })),
      };
      const run: PicoImageRun = {
        id: imageId,
        deviceId: id,
        features: manifest.features,
        wiring: current.wiring,
        status: "queued",
        createdAt: this.now(),
        updatedAt: this.now(),
        message: "Module package queued",
        downloadedBytes: 0,
        baselineInstallId: report.installId,
        baselineBootId: report.bootId,
        manifest,
        startupVerified: false,
      };
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.save(run);
        for (const file of files)
          this.db.prepare("INSERT INTO pico_image_file VALUES(?,?,?)").run(imageId, file.name, file.data);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      return run;
    } finally {
      this.preparing.delete(id);
    }
  }
  moduleManifest(id: string) {
    return this.state(id).history.find((run) => run.manifest.module !== undefined && active(run))?.manifest ?? null;
  }
  moduleResult(id: string, report: ModuleReport) {
    const update = report.lastUpdate;
    if (!update) return;
    const run = this.state(id).history.find((run) => run.id === update.id && run.manifest.module?.id === update.module);
    if (!run || !active(run)) return;
    const module = report.modules.find((item) => item.id === run.manifest.module?.id);
    if (
      update.status === "verified" &&
      module &&
      module.version === run.manifest.module?.version &&
      (module.ready || !module.enabled) &&
      report.bootId === run.baselineBootId
    ) {
      run.status = "verified";
      run.startupVerified = true;
      run.downloadedBytes = run.manifest.totalBytes;
      run.message = "Module updated without restarting the Pico";
    } else {
      run.status = "failed";
      run.message = update.error ?? "Module did not confirm its update";
    }
    this.save(run);
  }
  file(id: string, value: unknown) {
    const f = new Fields(value, "image file request")
      .only("imageId", "name", "offset")
      .required("imageId", "name", "offset");
    const imageId = f.string("imageId"),
      name = f.string("name"),
      offset = f.int("offset");
    const run = this.state(id).history.find((run) => run.id === imageId);
    if (!run || !active(run)) throw new HealthError(404, "Active image not found");
    if (!name || offset === null || offset < 0) throw new HealthError(400, "Invalid image file offset");
    const file = this.db.prepare("SELECT data FROM pico_image_file WHERE image_id=? AND name=?").get(run.id, name);
    const data = file?.["data"];
    if (!(data instanceof Uint8Array) || offset > data.length) throw new HealthError(404, "Image file not found");
    run.status = "downloading";
    run.message = "Sending " + name;
    this.save(run);
    return {
      imageId: run.id,
      name,
      offset,
      data: Buffer.from(data)
        .subarray(offset, offset + settings().ota.chunkBytes)
        .toString("hex"),
    };
  }
  report(id: string, value: unknown) {
    const f = new Fields(value, "image report")
      .only(
        "protocol",
        "sequence",
        "installId",
        "bootId",
        "features",
        "hardware",
        "checks",
        "phase",
        "updateId",
        "downloadedBytes",
        "message",
      )
      .required(
        "protocol",
        "sequence",
        "installId",
        "bootId",
        "features",
        "hardware",
        "checks",
        "phase",
        "updateId",
        "downloadedBytes",
        "message",
      );
    const installId = f.string("installId"),
      bootId = f.string("bootId"),
      sequence = f.int("sequence"),
      phase = f.string("phase"),
      updateId = f.string("updateId"),
      downloaded = f.int("downloadedBytes"),
      message = f.string("message");
    const features = imageFeatures(f.list("features"), false, false);
    if (
      f.int("protocol") !== imageProtocol ||
      !installId ||
      !/^[a-f0-9]{32}$/.test(installId) ||
      !bootId ||
      !/^[a-f0-9]{16,64}$/.test(bootId) ||
      sequence === null ||
      sequence < 0 ||
      downloaded === null ||
      downloaded < 0 ||
      !["ready", "downloading", "staged", "booting", "failed"].includes(phase ?? "") ||
      (updateId !== null && !/^[a-f0-9]{32}$/.test(updateId)) ||
      (message !== null && message.length > 240)
    )
      throw new HealthError(400, "Invalid image report");
    if (this.boot(id) !== bootId) throw new HealthError(409, "Image report must use the current health boot");
    const old = this.agent(id);
    const duplicate = old?.bootId === bootId && sequence <= old.sequence;
    const run = this.state(id).history.find((item) => item.id === (phase === "ready" ? installId : updateId));
    if (!duplicate) {
      this.db
        .prepare(
          "INSERT INTO pico_image_device VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET report=excluded.report",
        )
        .run(id, JSON.stringify({ protocol: imageProtocol, sequence, installId, bootId, features, phase }));
      if (run && (active(run) || (phase === "failed" && run.status === "verified"))) {
        if (downloaded > run.manifest.totalBytes) throw new HealthError(400, "Invalid image download progress");
        if (phase === "failed") {
          run.status = "failed";
          run.message = message ?? "The Pico retained or restored its previous image";
        } else if (phase === "downloading" || phase === "staged") {
          if (installId !== run.baselineInstallId)
            throw new HealthError(409, "Image transfer came from a different installation");
          run.status = phase === "staged" ? "booting" : "downloading";
          run.downloadedBytes = downloaded;
          run.message =
            phase === "staged"
              ? "Image staged; waiting for its startup"
              : "The Pico is downloading its application image";
        } else if (phase === "booting" || (phase === "ready" && run.startupVerified)) {
          const checks = new Fields(f.value("checks"), "function checks");
          if (
            installId !== run.id ||
            bootId === run.baselineBootId ||
            JSON.stringify(features) !== JSON.stringify(run.features) ||
            !requiredImageFeatures.every((feature) => checks.bool(feature) === true)
          ) {
            run.status = "failed";
            run.message = "The new runtime did not verify its core services";
          } else {
            run.startupVerified = true;
            run.status = phase === "ready" ? "verified" : "booting";
            run.message =
              phase === "ready"
                ? "The new runtime booted and confirmed activation"
                : "Startup verified; waiting for the Pico to confirm activation";
            run.downloadedBytes = run.manifest.totalBytes;
          }
        }
        this.save(run);
      }
    }
    const currentRun = this.state(id).history.find((item) => item.id === updateId);
    const queued = this.state(id).history.find(
      (item) => item.manifest.module === undefined && active(item) && item.baselineInstallId === installId,
    );
    return {
      manifest: phase === "ready" && queued ? queued.manifest : null,
      activate: phase === "staged" && currentRun?.status === "booting",
      confirm: phase === "booting" && currentRun?.startupVerified === true && currentRun.status !== "failed",
    };
  }
}
