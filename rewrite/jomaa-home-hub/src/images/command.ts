import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import { picoDeviceWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { validFeatures, isWifiTransport, type WifiTransport } from "../pico-pins.js";
import { wifiSettings } from "./selection.js";
import {
  PicoError,
  type PicoImager,
  type PicoTarget,
  type PicoState,
  type FlashRequest,
  type ImageSettings,
  type Feature,
} from "./types.js";
/** Runs the image component without a shell and accepts its structured output only. */
export class ImageCommand implements PicoImager {
  constructor(private readonly settings: ImageSettings) {}

  private command(
    args: string[],
    seconds: number,
    flash: { request: FlashRequest; emit: (event: unknown) => void } | null,
    value?: unknown,
    message = "Imaging stopped or exceeded its deadline; check the feature results",
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const [program, ...prefix] = this.settings.command;
      if (!program) {
        reject(new PicoError(503, "Image command is unavailable"));
        return;
      }
      const child = spawn(program, [...prefix, ...args], {
        cwd: fileURLToPath(releaseRoot),
        stdio: ["pipe", "pipe", "ignore"],
        detached: process.platform !== "win32",
      });
      let output = "";
      let size = 0;
      let failed = false;
      const stop = () => {
        failed = true;
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* The child has exited. */
        }
      };
      const timer = setTimeout(stop, seconds * 1000);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > this.settings.maxOutputBytes) {
          stop();
          return;
        }
        output += chunk.toString("utf8");
        if (flash) {
          for (let newline = output.indexOf("\n"); newline >= 0; newline = output.indexOf("\n")) {
            const line = output.slice(0, newline);
            output = output.slice(newline + 1);
            try {
              flash.emit(parseJson(line));
            } catch {
              stop();
              return;
            }
          }
        }
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new PicoError(503, "The image command could not start"));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (failed || code !== 0 || (flash && output.trim())) {
          reject(new PicoError(503, message));
          return;
        }
        if (flash) resolve(undefined);
        else {
          try {
            resolve(parseJson(output));
          } catch {
            reject(new PicoError(503, "Invalid response from the image component"));
          }
        }
      });
      child.stdin.on("error", () => {
        /* Process failure is reported by close. */
      });
      child.stdin.end(flash ? JSON.stringify(flash.request) : value === undefined ? "" : JSON.stringify(value));
    });
  }

  async discover(): Promise<PicoTarget[]> {
    const result = new Fields(
      await this.command(["discover"], this.settings.commandTimeoutSeconds, null),
      "USB inventory",
    );
    return result.list("targets").map((value) => {
      const f = new Fields(value, "USB target");
      const id = f.string("id");
      const mode = f.string("mode");
      if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || (mode !== "runtime" && mode !== "bootsel"))
        throw new PicoError(503, "Invalid USB inventory");
      return {
        id,
        mode,
        name: f.string("name") ?? id,
        uniqueId: f.string("uniqueId"),
        description: f.string("description") ?? "",
        available: f.bool("available") === true,
        unavailableReason: f.string("unavailableReason"),
      };
    });
  }
  async catalog(): Promise<{ features: Feature[]; defaultWifiTransport: WifiTransport }> {
    const result = new Fields(
      await this.command(["catalog"], this.settings.commandTimeoutSeconds, null),
      "image catalog",
    );
    const features = result.list("features").map((value) => {
      const f = new Fields(value, "image feature");
      const id = f.string("id");
      const dependencies = (key: string) => {
        const values = f.list(key);
        const ids = values.filter((x): x is string => typeof x === "string");
        if (ids.length !== values.length) throw new PicoError(503, "Invalid image catalog");
        return ids;
      };
      if (!id) throw new PicoError(503, "Invalid image catalog");
      return {
        id,
        label: f.string("label") ?? id,
        description: f.string("description") ?? "",
        requires: dependencies("requires"),
        ...(f.has("requiresAny") ? { requiresAny: dependencies("requiresAny") } : {}),
        default: f.bool("default") === true,
      };
    });
    if (
      !features.length ||
      new Set(features.map((x) => x.id)).size !== features.length ||
      features.some((x) => [...x.requires, ...(x.requiresAny ?? [])].some((id) => !features.some((y) => y.id === id)))
    )
      throw new PicoError(503, "Invalid image catalog");
    const defaultWifiTransport = result.string("defaultWifiTransport");
    if (!isWifiTransport(defaultWifiTransport)) throw new PicoError(503, "Invalid radio default");
    return { features, defaultWifiTransport };
  }
  async flash(targetId: string, request: FlashRequest, emit: (event: unknown) => void): Promise<void> {
    await this.command(["flash", "--target", targetId], this.settings.flashTimeoutSeconds, { request, emit });
  }
  async state(targetId: string): Promise<PicoState> {
    return this.readState(
      await this.command(["state", "--target", targetId], this.settings.inspectionTimeoutSeconds, null),
    );
  }
  async configure(targetId: string, wiring: PicoWiring): Promise<PicoState> {
    return this.readState(
      await this.command(
        ["configure", "--target", targetId],
        this.settings.inspectionTimeoutSeconds,
        null,
        wiring,
        "Pico wiring was not confirmed; check USB access and refresh",
      ),
    );
  }
  private readState(value: unknown): PicoState {
    const f = new Fields(value, "Pico state").only("features", "wifi", "wiring").required("features", "wifi");
    const ids = f.list("features");
    if (!validFeatures(ids, wiringCatalog().features)) throw new PicoError(503, "Invalid installed image features");
    const features = [...ids];
    const network = f.value("wifi");
    let wifi: PicoState["wifi"] = null;
    if (network !== null) {
      const saved = new Fields(network, "saved Wi-Fi").only("ssid", "transport").required("ssid", "transport");
      const settings = wifiSettings({
        ssid: saved.string("ssid"),
        transport: saved.string("transport"),
        password: null,
      });
      wifi = { ssid: settings.ssid, transport: settings.transport };
    }
    return {
      features,
      wifi,
      ...(f.has("wiring") ? { wiring: picoDeviceWiring(f.value("wiring"), wifi?.transport ?? null, features) } : {}),
    };
  }
}
