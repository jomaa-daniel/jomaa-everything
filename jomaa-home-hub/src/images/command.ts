import { once } from "node:events";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
import { picoDeviceWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { validFeatures } from "../pico-pins.js";
import { wifiSettings } from "./selection.js";
import { imageCatalog } from "./catalog.js";
import {
  PicoError,
  type PicoImager,
  type PicoTarget,
  type PicoState,
  type FlashRequest,
  type ImageSettings,
} from "./types.js";

const stopped = "Imaging stopped or exceeded its deadline; check the feature results";
type Emit = (event: unknown) => void;
/** Count bytes before decoding UTF-8 and parse only complete event lines. */
function outputReader(remaining: number, emit?: Emit) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  return {
    accept(chunk: Buffer) {
      remaining -= chunk.byteLength;
      if (remaining < 0) throw new Error("Image output is too large");
      pending += decoder.write(chunk);
      if (!emit) return;
      const records = pending.split("\n");
      pending = records.pop() ?? "";
      for (const record of records) emit(parseJson(record));
    },
    finish() {
      const text = pending + decoder.end();
      if (emit) {
        if (text.trim()) throw new PicoError(503, stopped);
        return;
      }
      try {
        return parseJson(text);
      } catch {
        throw new PicoError(503, "Invalid response from the image component");
      }
    },
  };
}

enum UsbMode {
  Runtime = "runtime",
  Bootsel = "bootsel",
}
function target(row: unknown): PicoTarget {
  const device = new Fields(row, "USB target");
  const raw = device.string("mode");
  const mode = Object.values(UsbMode).find((candidate) => candidate === raw);
  const id = device.string("id");
  if (mode === undefined || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new PicoError(503, "Invalid USB inventory");
  return {
    id,
    mode,
    available: device.bool("available") ?? false,
    name: device.string("name") ?? id,
    description: device.string("description") ?? "",
    uniqueId: device.string("uniqueId"),
    unavailableReason: device.string("unavailableReason"),
  };
}
function savedRadio(value: unknown) {
  if (value === null) return null;
  const network = new Fields(value, "saved Wi-Fi").exact("ssid", "transport");
  const wifi = wifiSettings({ ssid: network.value("ssid"), transport: network.value("transport"), password: null });
  return { ssid: wifi.ssid, transport: wifi.transport };
}
function state(value: unknown): PicoState {
  const fields = new Fields(value, "Pico state").required("features", "wifi").only("features", "wifi", "wiring");
  const values = fields.list("features");
  if (!validFeatures(values, wiringCatalog().features)) throw new PicoError(503, "Invalid installed image features");
  const wifi = savedRadio(fields.value("wifi"));
  const features = [...values];
  if (!fields.has("wiring")) return { features, wifi };
  const wiring = picoDeviceWiring(fields.value("wiring"), wifi?.transport ?? null, features);
  return { features, wifi, wiring };
}
enum Action {
  Discover = "discover",
  Catalog = "catalog",
  State = "state",
  Configure = "configure",
  Flash = "flash",
}
type Request =
  | [Action.Discover | Action.Catalog]
  | [Action.State, string]
  | [Action.Configure, string, PicoWiring]
  | [Action.Flash, string, FlashRequest, Emit];

/** A child keeps its USB slot until all output arrives or its entire process group stops. */
export class ImageCommand implements PicoImager {
  constructor(private readonly settings: ImageSettings) {}
  async #execute(...[operation, id, input, emit]: Request) {
    const { command, maxOutputBytes, commandTimeoutSeconds, flashTimeoutSeconds, inspectionTimeoutSeconds } =
      this.settings;
    const [program, ...args] = command;
    if (!program) throw new PicoError(503, "Image command is unavailable");
    args.push(operation);
    if (id !== undefined) args.push("--target", id);
    const seconds = emit ? flashTimeoutSeconds : id === undefined ? commandTimeoutSeconds : inspectionTimeoutSeconds;
    const detached = process.platform !== "win32";
    const child = spawn(program, args, { cwd: releaseRoot, detached, stdio: ["pipe", "pipe", "ignore"] });
    const output = outputReader(maxOutputBytes, emit);
    let failed = false;
    const stoppedEarly = () => failed;
    function cancel() {
      if (stoppedEarly()) return;
      failed = true;
      try {
        if (detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* The child may have exited after its last write. */
      }
    }
    const deadline = setTimeout(cancel, seconds * 1000);
    try {
      child.stdout.on("data", (chunk: Buffer) => {
        if (stoppedEarly()) return;
        try {
          output.accept(chunk);
        } catch {
          cancel();
        }
      });
      child.stdin.on("error", () => {}).end(JSON.stringify(input));
      const outcome: readonly unknown[] = await once(child, "close").catch(() => {
        throw new PicoError(503, "The image command could not start");
      });
      if (stoppedEarly() || outcome[0] !== 0) {
        const problem =
          operation === Action.Configure ? "Pico wiring was not confirmed; check USB access and refresh" : stopped;
        throw new PicoError(503, problem);
      }
      return output.finish();
    } finally {
      clearTimeout(deadline);
    }
  }
  async discover() {
    return new Fields(await this.#execute(Action.Discover), "USB inventory").list("targets").map(target);
  }
  async catalog() {
    return imageCatalog(new Fields(await this.#execute(Action.Catalog), "image catalog"));
  }
  async flash(id: string, request: FlashRequest, emit: Emit) {
    await this.#execute(Action.Flash, id, request, emit);
  }
  async state(id: string) {
    return state(await this.#execute(Action.State, id));
  }
  async configure(id: string, wiring: PicoWiring) {
    return state(await this.#execute(Action.Configure, id, wiring));
  }
}
