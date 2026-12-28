import type { RGB } from "../device.js";
const maxLevel = 254;
export function pctToLevel(pct: number): number {
  return Math.max(1, Math.round((pct * maxLevel) / 100));
}

export function levelToPct(level: number): number {
  return Math.round((level * 100) / maxLevel);
}

export function kelvinToMireds(k: number): number {
  return Math.round(1e6 / k);
}

export function miredsToKelvin(m: number): number {
  return Math.round(1e6 / m);
}

/** Converts to Matter's 0-254 hue and saturation scales. */
export function rgbToHueSat(c: RGB): [hue: number, saturation: number] {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  const d = hi - lo;
  let h: number;
  if (d === 0) {
    h = 0;
  } else if (hi === r) {
    h = ((g - b) / d) % 6;
  } else if (hi === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h *= 60;
  if (h < 0) {
    h += 360;
  }
  const s = hi > 0 ? d / hi : 0;
  return [Math.round((h / 360) * 254), Math.round(s * 254)];
}
