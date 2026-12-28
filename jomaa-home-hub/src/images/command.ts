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
type Job = { args: string[]; seconds: number; input?: FlashRequest | PicoWiring; emit?: Emit; failure?: string };

/** UTF-8 glyphs and event boundaries can span reads. Enforce the byte budget before decoding. */
class ImagerOutput {
  readonly #utf8 = new StringDecoder("utf8");
  #pending = "";
  constructor(
    private remaining: number,
    private readonly emit?: Emit,
  ) {}
  accept(bytes: Buffer) {
    this.remaining -= bytes.byteLength;
    if (this.remaining < 0) throw new Error("Image output is too large");
    this.#pending += this.#utf8.write(bytes);
    if (!this.emit) return;
    const lines = this.#pending.split("\n");
    this.#pending = lines.pop() ?? "";
    for (const line of lines) this.emit(parseJson(line));
  }
  finish() {
    const tail = this.#pending + this.#utf8.end();
    if (this.emit) {
      if (tail.trim()) throw new PicoError(503, stopped);
      return;
    }
    try {
      return parseJson(tail);
    } catch {
      throw new PicoError(503, "Invalid response from the image component");
    }
  }
}

enum UsbMode {
  Runtime = "runtime",
  Bootsel = "bootsel",
}
function target(row: unknown): PicoTarget {
  const device = new Fields(row, "USB target");
  const mode = device.string("mode");
  if (mode !== UsbMode.Runtime && mode !== UsbMode.Bootsel) throw new PicoError(503, "Invalid USB inventory");
  const id = device.string("id") ?? "";
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new PicoError(503, "Invalid USB inventory");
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
  const network = new Fields(value, "saved Wi-Fi").only("ssid", "transport").required("ssid", "transport");
  const { ssid, transport } = wifiSettings({
    ssid: network.string("ssid"),
    transport: network.string("transport"),
    password: null,
  });
  return { ssid, transport };
}
function state(value: unknown): PicoState {
  const fields = new Fields(value, "Pico state").required("features", "wifi").only("features", "wifi", "wiring");
  const values = fields.list("features");
  if (!validFeatures(values, wiringCatalog().features)) throw new PicoError(503, "Invalid installed image features");
  const features = Array.from(values);
  const wifi = savedRadio(fields.value("wifi"));
  const result: PicoState = { features, wifi };
  if (fields.has("wiring")) result.wiring = picoDeviceWiring(fields.value("wiring"), wifi?.transport ?? null, features);
  return result;
}

/** All operations own their process until the final output arrives or the process group stops. */
export class ImageCommand implements PicoImager {
  constructor(private readonly settings: ImageSettings) {}
  async #execute(job: Job): Promise<unknown> {
    const [program, ...prefix] = this.settings.command;
    if (!program) throw new PicoError(503, "Image command is unavailable");
    const detached = process.platform !== "win32";
    const child = spawn(program, prefix.concat(job.args), {
      cwd: releaseRoot,
      detached,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const output = new ImagerOutput(this.settings.maxOutputBytes, job.emit);
    let aborted = false;
    const interrupted = () => aborted;
    const stop = () => {
      if (aborted) return;
      aborted = true;
      try {
        if (detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* The process can exit while its final output drains. */
      }
    };
    const timer = setTimeout(stop, 1000 * job.seconds);
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("error", () => {
        reject(new PicoError(503, "The image command could not start"));
      });
      child.once("close", resolve);
    });
    try {
      child.stdout.on("data", (bytes: Buffer) => {
        if (aborted) return;
        try {
          output.accept(bytes);
        } catch {
          stop();
        }
      });
      child.stdin.on("error", () => {}).end(JSON.stringify(job.input));
      const exit = await closed;
      if (interrupted() || exit !== 0) throw new PicoError(503, job.failure ?? stopped);
      return output.finish();
    } finally {
      clearTimeout(timer);
    }
  }
  async discover() {
    const response = await this.#execute({ args: ["discover"], seconds: this.settings.commandTimeoutSeconds });
    return new Fields(response, "USB inventory").list("targets").map(target);
  }
  async catalog() {
    const response = await this.#execute({ args: ["catalog"], seconds: this.settings.commandTimeoutSeconds });
    return imageCatalog(new Fields(response, "image catalog"));
  }
  async flash(targetId: string, input: FlashRequest, emit: Emit) {
    await this.#execute({
      args: ["flash", "--target", targetId],
      seconds: this.settings.flashTimeoutSeconds,
      input,
      emit,
    });
  }
  async state(targetId: string) {
    const response = await this.#execute({
      args: ["state", "--target", targetId],
      seconds: this.settings.inspectionTimeoutSeconds,
    });
    return state(response);
  }
  async configure(targetId: string, input: PicoWiring) {
    const response = await this.#execute({
      args: ["configure", "--target", targetId],
      seconds: this.settings.inspectionTimeoutSeconds,
      input,
      failure: "Pico wiring was not confirmed; check USB access and refresh",
    });
    return state(response);
  }
}
