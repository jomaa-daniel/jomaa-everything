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

function blend(from, to, amount) {
  return from.map((value, index) =>
    Math.round(value + (to[index] - value) * amount),
  );
}
function rgb(channels) {
  return `rgb(${channels.join(" ")})`;
}
function gradient(...points) {
  return "linear-gradient(to right, " + points.join(", ") + ")";
}
export const temperatureGradient = gradient(
  ...stops.map((point) => rgb(point.channels) + " " + point.level + "%"),
);

export function temperatureWord(percent) {
  if (percent < 35) return "Warm";
  return percent > 65 ? "Cool" : "Neutral";
}

export function whitePoint(percent) {
  let left = stops[0];
  if (percent <= left.level) return left.channels;
  for (const right of stops.slice(1)) {
    if (percent <= right.level) {
      const ratio = (percent - left.level) / (right.level - left.level);
      return blend(left.channels, right.channels, ratio);
    }
    left = right;
  }
  return left.channels;
}

function luminance([red, green, blue]) {
  function linear(channel) {
    const scaled = channel / 255;
    return scaled <= 0.03928
      ? scaled / 12.92
      : ((scaled + 0.055) / 1.055) ** 2.4;
  }
  return linear(red) * 0.2126 + linear(green) * 0.7152 + linear(blue) * 0.0722;
}

export function colors(hex, percent) {
  const channels = hex
    ? hex
        .slice(1)
        .match(/../g)
        .map((pair) => parseInt(pair, 16))
    : whitePoint(percent);
  const glow = rgb(channels);
  const tint = (base) => rgb(blend(channels, [base, base, base], 0.75));
  return {
    glow,
    ink: luminance(channels) > 0.18 ? "#1d1405" : "#fff",
    gradient: gradient(tint(0), glow + " 55%", tint(255)),
  };
}

export class CustomSwatches {
  #colors = new Map();
  constructor() {
    let stored;
    try {
      stored = JSON.parse(localStorage.getItem(slots));
    } catch {}
    for (const button of document.querySelectorAll(".swatch[data-custom]")) {
      const key = button.dataset.custom;
      if (!Object.hasOwn(custom, key)) throw new Error("Unknown custom color");
      const value = stored?.[key];
      this.#colors.set(
        button,
        typeof value === "string" && /^#[\da-f]{6}$/i.test(value)
          ? value
          : custom[key],
      );
    }
  }
  color(button) {
    return this.#colors.get(button) ?? button.dataset.color;
  }
  set(button, color, announce) {
    if (!this.#colors.has(button) || !PALETTE.includes(color)) return;
    this.#colors.set(button, color);
    const saved = Object.fromEntries(
      Array.from(this.#colors, ([item, value]) => [item.dataset.custom, value]),
    );
    try {
      localStorage.setItem(slots, JSON.stringify(saved));
    } catch {
      announce("This browser couldn't save the custom color.");
    }
  }
}
