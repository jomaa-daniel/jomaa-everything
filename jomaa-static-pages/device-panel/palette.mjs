const stop = (level, red, green, blue) => ({
  level,
  channels: [red, green, blue],
});
const stops = [
  stop(0, 255, 150, 70),
  stop(50, 255, 222, 186),
  stop(100, 222, 234, 255),
];
const slots = "device-panel.custom-colors";
const custom = { "custom-1": "#007aff", "custom-2": "#af52de" };
export const PALETTE = Object.freeze(
  [
    ["#ff0000", "#ff6b2c", "#ff8000", "#ffcc00", "#c7e600", "#34c759"],
    ["#00c7a3", "#32ade6", "#007aff", "#5856d6", "#af52de", "#ff2d92"],
    ["#ff8a80", "#ffab80", "#ffc680", "#ffe680", "#e3f280", "#8fe0a4"],
    ["#80e3d1", "#99d6f2", "#80bcff", "#aaa9eb", "#d7a8ee", "#ff96c8"],
  ].flat(),
);
function mix(start, end, fraction) {
  return start.map((value, i) =>
    Math.round(value + (end[i] - value) * fraction),
  );
}
const cssColor = (channels) => "rgb(" + channels.join(" ") + ")";
export const temperatureGradient =
  "linear-gradient(to right, " +
  stops
    .map(({ level, channels }) => cssColor(channels) + " " + level + "%")
    .join(", ") +
  ")";

export function temperatureWord(percent) {
  return percent > 65 ? "Cool" : percent < 35 ? "Warm" : "Neutral";
}
export function whitePoint(percent) {
  const end = stops.findIndex(({ level }) => percent < level);
  if (end <= 0) return stops[end === 0 ? 0 : stops.length - 1].channels;
  const lo = stops[end - 1],
    hi = stops[end];
  return mix(
    lo.channels,
    hi.channels,
    (percent - lo.level) / (hi.level - lo.level),
  );
}

function linear(component) {
  const ratio = component / 255;
  if (ratio <= 0.03928) return ratio / 12.92;
  return Math.pow((ratio + 0.055) / 1.055, 2.4);
}

export function colors(hex, percent) {
  const channels = hex
    ? hex
        .slice(1)
        .match(/../g)
        .map((digits) => Number.parseInt(digits, 16))
    : whitePoint(percent);
  const [r, g, b] = channels.map(linear);
  const contrast = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const dim = cssColor(mix(channels, [0, 0, 0], 0.75));
  const bright = cssColor(mix(channels, [255, 255, 255], 0.75));
  const glow = cssColor(channels);
  return {
    glow,
    ink: contrast > 0.18 ? "#1d1405" : "#fff",
    gradient:
      "linear-gradient(to right, " +
      dim +
      ", " +
      glow +
      " 55%, " +
      bright +
      ")",
  };
}

export class CustomSwatches {
  #colors = { ...custom };
  constructor() {
    try {
      const values = JSON.parse(localStorage.getItem(slots));
      for (const key of Object.keys(custom)) {
        const value = values?.[key];
        if (typeof value === "string" && /^#[\da-f]{6}$/i.test(value))
          this.#colors[key] = value;
      }
    } catch {}
  }
  color(button) {
    const { color, custom } = button.dataset;
    return color ?? this.#colors[custom];
  }
  set(button, color, announce) {
    this.#colors[button.dataset.custom] = color;
    try {
      localStorage.setItem(slots, JSON.stringify(this.#colors));
    } catch {
      announce("This browser couldn't save the custom color.");
    }
  }
}
