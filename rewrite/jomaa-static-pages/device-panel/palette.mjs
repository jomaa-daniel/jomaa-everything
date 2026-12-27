const TEMPERATURE_STOPS = [
  [0, [255, 150, 70]],
  [50, [255, 222, 186]],
  [100, [222, 234, 255]],
];
const CUSTOM_COLORS_KEY = "device-panel.custom-colors";
const DEFAULT_CUSTOM_COLORS = { "custom-1": "#007aff", "custom-2": "#af52de" };
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** Colors offered for the custom swatches: vivid hues, then softer tints. */
const PALETTE = [
  "#ff0000",
  "#ff6b2c",
  "#ff8000",
  "#ffcc00",
  "#c7e600",
  "#34c759",
  "#00c7a3",
  "#32ade6",
  "#007aff",
  "#5856d6",
  "#af52de",
  "#ff2d92",
  "#ff8a80",
  "#ffab80",
  "#ffc680",
  "#ffe680",
  "#e3f280",
  "#8fe0a4",
  "#80e3d1",
  "#99d6f2",
  "#80bcff",
  "#aaa9eb",
  "#d7a8ee",
  "#ff96c8",
];

function interpolate(value) {
  const index = value >= 50 ? 1 : 0;
  const [start, from] = TEMPERATURE_STOPS[index];
  const [end, to] = TEMPERATURE_STOPS[index + 1];
  const t = (value - start) / (end - start);
  return from.map((channel, i) => Math.round(channel + (to[i] - channel) * t));
}

const rgb = (channels) => `rgb(${channels.join(" ")})`;

/** A dim-to-bright gradient in one hue, for the brightness track. */
function brightnessGradient(channels) {
  const dim = channels.map((channel) => Math.round(channel * 0.25));
  const bright = channels.map((channel) =>
    Math.round(channel + (255 - channel) * 0.75),
  );
  return `linear-gradient(to right, ${rgb(dim)}, ${rgb(channels)} 55%, ${rgb(bright)})`;
}

const hexChannels = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** True when dark text reads better than white on the color. */
function isLight(channels) {
  const [r, g, b] = channels.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18;
}

function temperatureWord(value) {
  if (value < 35) return "Warm";
  if (value > 65) return "Cool";
  return "Neutral";
}

function loadCustomColors() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(CUSTOM_COLORS_KEY) ?? "null");
  } catch {
    stored = null;
  }
  return Object.fromEntries(
    Object.entries(DEFAULT_CUSTOM_COLORS).map(([id, color]) => [
      id,
      stored !== null &&
      typeof stored[id] === "string" &&
      HEX_COLOR.test(stored[id])
        ? stored[id]
        : color,
    ]),
  );
}

export function persistColors(colors, announce) {
  try {
    localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(colors));
  } catch {
    announce("This browser couldn't save the custom color.");
  }
}
export {
  TEMPERATURE_STOPS,
  PALETTE,
  interpolate,
  rgb,
  brightnessGradient,
  hexChannels,
  isLight,
  temperatureWord,
  loadCustomColors,
};
