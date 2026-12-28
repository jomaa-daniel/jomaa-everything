import type { RGB } from "../device.js";
const maxLevel = 254;
function scale(value: number, source: number, target: number) {
  return Math.round((value * target) / source);
}

export function pctToLevel(pct: number): number {
  return Math.max(1, scale(pct, 100, maxLevel));
}
export function levelToPct(level: number): number {
  return scale(level, maxLevel, 100);
}
/** The same reciprocal conversion maps either scale onto the other. */
const reciprocal = (value: number) => Math.round(1e6 / value);
export { reciprocal as kelvinToMireds, reciprocal as miredsToKelvin };

/** Converts to Matter's 0-254 hue and saturation scales. */
export function rgbToHueSat({ r, g, b }: RGB): [hue: number, saturation: number] {
  const red = r / 255,
    green = g / 255,
    blue = b / 255;
  const peak = Math.max(red, green, blue);
  const span = peak - Math.min(red, green, blue);
  if (!span) return [0, 0];
  const sector =
    peak === red ? (green - blue) / span : peak === green ? 2 + (blue - red) / span : 4 + (red - green) / span;
  const degrees = 60 * sector;
  const angle = degrees < 0 ? degrees + 360 : degrees;
  return [Math.round((angle / 360) * maxLevel), Math.round((span / peak) * maxLevel)];
}
