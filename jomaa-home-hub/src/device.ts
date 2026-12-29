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
export interface Command {
  on: boolean | null;
  brightness: number | null;
  colorTemperaturePct: number | null;
  color: RGB | null;
}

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
  const { on, brightness, colorTemperaturePct, color } = command;
  if ([on, brightness, colorTemperaturePct, color].every((value) => value === null))
    throw new InvalidCommandError("no fields set");
  validateLevels(command);
}

export function validateLevels({
  brightness,
  colorTemperaturePct,
}: Pick<Command, "brightness" | "colorTemperaturePct">) {
  function check(field: string, value: number | null, minimum: number) {
    if (value !== null && !(value >= minimum && value <= 100))
      throw new InvalidCommandError(`${field} must be ${minimum}-100`);
  }
  check("brightness", brightness, 1);
  check("colorTemperaturePct", colorTemperaturePct, 0);
}

/** Power-off takes precedence. Only send fields implemented by this device. */
export function applicable(command: Command, capabilities: Features): Command {
  const { on, brightness, colorTemperaturePct, color } = command;
  if (on === false) return { ...noChange, on };
  return {
    on,
    brightness: capabilities.brightness ? brightness : null,
    colorTemperaturePct: capabilities.colorTemperature ? colorTemperaturePct : null,
    color: capabilities.color ? color : null,
  };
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
  const change = applicable(command, features);
  signal.throwIfAborted();
  if (change.on !== null) await output.power(change.on);
  signal.throwIfAborted();
  if (change.brightness !== null) await output.level(change.brightness);
  signal.throwIfAborted();
  if (change.colorTemperaturePct !== null) await output.white(change.colorTemperaturePct);
  signal.throwIfAborted();
  if (change.color !== null) await output.color(change.color);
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
    const channels = /^#([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})$/i.exec(s);
    if (!channels) throw new InvalidCommandError("color must look like #rrggbb");
    const read = (index: number) => Number.parseInt(channels[index] ?? "", 16);
    return new RGB(read(1), read(2), read(3));
  }
  /** The color packed as 0xRRGGBB, the form Govee expects. */
  toInt(): number {
    return (this.r * 256 + this.g) * 256 + this.b;
  }

  toString(): string {
    return "#" + Buffer.from([this.r, this.g, this.b]).toString("hex");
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
