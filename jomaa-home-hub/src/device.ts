/**
 * What a light reports back. brightness and colorTemperaturePct are both
 * 0-100. colorTemperaturePct runs from the device's warmest white (0) to its
 * coolest (100), so the same number means the same thing across brands.
 */
export interface State {
  on: boolean;
  brightness: number;
  colorTemperaturePct: number;
}

/** A partial update. null fields are left alone. */
export type Command = { [K in keyof State]: State[K] | null } & { color: RGB | null };

/** A command that changes nothing; spread it and set the fields to change. */
export const noChange: Command = Object.freeze({ on: null, brightness: null, colorTemperaturePct: null, color: null });

/** Which fields a device can actually change. A smart plug, say, only switches on and off. */
export interface Features {
  brightness: boolean;
  colorTemperature: boolean;
  color: boolean;
}

/** Every field, for devices that support them all. */
export const allFeatures: Features = Object.freeze({ brightness: true, colorTemperature: true, color: true });

/** No fields beyond on and off. */
export const noFeatures: Features = Object.freeze({ brightness: false, colorTemperature: false, color: false });

/** Anything the hub can send a command to. */
export interface Device {
  readonly id: string;
  readonly name: string;
  apply(cmd: Command, signal: AbortSignal): Promise<void>;
  state(signal: AbortSignal): Promise<State>;
  features(): Features;
  /** A composite expands its own members. A single light already is a leaf. */
  leaves?(): Device[];
}

/** A command rejected before anything was sent. */
export class InvalidCommandError extends Error {
  constructor(detail: string) {
    super(`invalid command: ${detail}`);
    this.name = "InvalidCommandError";
  }
}

/** Rejects empty commands and out-of-range values. */
export function validate(command: Command): void {
  if (
    command.on === null &&
    command.brightness === null &&
    command.colorTemperaturePct === null &&
    command.color === null
  )
    throw new InvalidCommandError("no fields set");
  validateLevels(command);
}
type Levels = Pick<Command, "brightness" | "colorTemperaturePct">;
export function validateLevels(levels: Levels) {
  function check(key: keyof Levels, minimum: number) {
    const value = levels[key];
    if (value === null || (value >= minimum && value <= 100)) return;
    throw new InvalidCommandError(key + " must be " + String(minimum) + "-100");
  }
  check("brightness", 1);
  check("colorTemperaturePct", 0);
}

/** Power-off takes precedence. Only send fields implemented by this device. */
export function applicable(command: Command, capabilities: Features): Command {
  if (command.on === false) return { ...noChange, on: false };
  const allowed = { ...noChange, on: command.on };
  if (capabilities.brightness) allowed.brightness = command.brightness;
  if (capabilities.colorTemperature) allowed.colorTemperaturePct = command.colorTemperaturePct;
  if (capabilities.color) allowed.color = command.color;
  return allowed;
}

/** All drivers send power before level and color, stopping at the first rejected operation. */
export async function applyLight(
  command: Command,
  features: Features,
  signal: AbortSignal,
  output: {
    power(on: boolean): Promise<void>;
    level(brightness: number): Promise<void>;
    white(percent: number): Promise<void>;
    color(value: RGB): Promise<void>;
  },
) {
  const request = applicable(command, features);
  signal.throwIfAborted();
  if (request.on !== null) await output.power(request.on);
  signal.throwIfAborted();
  if (request.brightness !== null) await output.level(request.brightness);
  signal.throwIfAborted();
  if (request.colorTemperaturePct !== null) await output.white(request.colorTemperaturePct);
  signal.throwIfAborted();
  if (request.color !== null) await output.color(request.color);
}

/** A color, written in JSON as "#rrggbb". */
export class RGB {
  constructor(
    readonly r: number,
    readonly g: number,
    readonly b: number,
  ) {}

  /** Parses "#rrggbb". */
  static parse(s: string): RGB {
    if (!/^#[a-f0-9]{6}$/i.test(s)) throw new InvalidCommandError("color must look like #rrggbb");
    const channels = Buffer.from(s.slice(1), "hex");
    return new RGB(channels.readUInt8(0), channels.readUInt8(1), channels.readUInt8(2));
  }
  /** The color packed as 0xRRGGBB, the form Govee expects. */
  toInt(): number {
    return (this.r * 256 + this.g) * 256 + this.b;
  }

  toString(): string {
    const channels = Buffer.from([this.r, this.g, this.b]);
    return `#${channels.toString("hex")}`;
  }

  toJSON(): string {
    return this.toString();
  }
}

/** Maps 0-100 onto a device's white range (0 = warmest). */
export function kelvinAtPct(minK: number, maxK: number, pct: number): number {
  const span = maxK - minK;
  return minK + Math.round((span * pct) / 100);
}

/** The inverse of kelvinAtPct, clamped to 0-100. */
export function pctFromKelvin(minK: number, maxK: number, k: number): number {
  if (k <= minK || maxK <= minK) return 0;
  if (k >= maxK) return 100;
  return Math.round(((k - minK) * 100) / (maxK - minK));
}

/** The message of anything thrown, for reporting per-device failures. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
