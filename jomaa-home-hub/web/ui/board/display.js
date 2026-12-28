import { element } from "./dom.js";
import { pinBus } from "/debug/pico-pins.js";

const edits = new WeakMap();

function writePixels(canvas, text) {
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  context.font = "bold 12px monospace";
  context.textBaseline = "top";
  context.fillStyle = "#06101c";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#91eeff";
  let row = 0,
    left = 3;
  const fits = () => {
    for (const char of text) {
      const step = context.measureText(char).width;
      const lineBreak = char === "\n";
      if (lineBreak || left + step > width) {
        row++;
        left = 3;
      }
      const top = 2 + row * 15;
      if (top + 12 > height) return false;
      if (lineBreak) continue;
      context.fillText(char, left, top);
      left += step;
    }
    return true;
  };
  const complete = fits();
  // Threshold the preview once before copying the exact same frame into its controls.
  const bitmap = context.getImageData(0, 0, width, height);
  const colors = [
    [6, 16, 28],
    [145, 238, 255],
  ];
  for (let channel = 2; channel < bitmap.data.length; channel += 4)
    bitmap.data.set(colors[bitmap.data[channel] >> 7], channel - 2);
  context.putImageData(bitmap, 0, 0);
  return complete;
}

function liveMessage({ temperature, fans }) {
  const heading = temperature === null ? "No sensor" : temperature + " °C";
  const motors = fans.map(({ pwm, percent, motorRpm }) => "GP" + pwm + " " + percent + "% " + motorRpm + " RPM");
  return [heading, ...motors].join("\n");
}

class Display {
  constructor(part, data, clock, address, powered) {
    this.part = part;
    this.data = data;
    this.clock = clock;
    this.address = address;
    const connected = data !== null && clock !== null;
    this.label = (connected ? "I²C" + pinBus(data) + " GP" + data + "/GP" + clock : "I²C") + " · " + address;
    if (!powered) this.error = "Connect 3V3 and GND";
    else if (!connected) this.error = "Connect SDA and SCL";
    else if (pinBus(data) !== pinBus(clock)) this.error = "Use the same I²C bus";
  }
  controls({ outputs, run }, override) {
    const input = element("textarea");
    input.setAttribute("aria-label", "Message for " + this.label);
    input.placeholder = "Type a message";
    input.disabled = !!this.error;
    input.value = edits.get(this.part) ?? override ?? "";
    input.oninput = () => edits.set(this.part, input.value);
    const group = element("div");
    group.className = "screen-actions";
    const add = (title, onClick) => {
      const action = Object.assign(element("button", title), { type: "button", disabled: !!this.error });
      action.onclick = () => {
        edits.delete(this.part);
        onClick(outputs.screens, this.part.id);
        run();
      };
      group.append(action);
    };
    add("Send text", (screens, id) => {
      screens[id] = input.value;
    });
    add("Live readings", (screens, id) => {
      delete screens[id];
    });
    add("Clear", (screens, id) => {
      screens[id] = "";
    });
    return [input, group];
  }
  render(options, live) {
    const override = options.outputs.screens[this.part.id];
    const text = override ?? live;
    const drawing = this.part.querySelector(".oled-pixels");
    drawing.hidden = false;
    const complete = writePixels(drawing, this.error ? "" : text);
    let message = override === undefined ? "Live readings" : text ? "Text sent" : "Screen cleared";
    if (!complete) message = "Text clipped to display";
    const status = element("small", this.error || message);
    status.setAttribute("role", "status");
    status.classList.toggle("warning", !!this.error);
    const info = Object.assign(element("div"), { className: "screen-info" });
    info.append(element("strong", options.model.oled.model + " · " + this.label), status);
    const preview = Object.assign(element("canvas"), { width: drawing.width, height: drawing.height });
    preview.setAttribute("aria-label", this.error || text || "Blank screen");
    preview.getContext("2d").drawImage(drawing, 0, 0);
    const panel = Object.assign(element("section"), { className: "screen-command" });
    panel.append(preview, info);
    if (!options.readOnly) panel.append(...this.controls(options, override));
    return panel;
  }
}

export class DisplayBus {
  #devices = [];
  #addresses = new Map();
  add(part, data, clock, address, powered) {
    const device = new Display(part, data, clock, address, powered);
    this.#devices.push(device);
    if (device.error) return;
    let bus = this.#addresses;
    for (const pin of [data, clock]) {
      if (!bus.has(pin)) bus.set(pin, new Map());
      bus = bus.get(pin);
    }
    const other = bus.get(address);
    if (other) {
      other.error = device.error = "Address conflict · change one display address";
    } else bus.set(address, device);
  }
  render(options, monitor) {
    const live = liveMessage(options.result);
    return this.#devices.map((device) => {
      const { data, clock, address, error, part } = device;
      const override = options.outputs.screens[part.id];
      const badge = error ? undefined : "OLED";
      const mode = override === undefined ? "Live readings" : override || "Clear";
      monitor.output(data, "SDA · OLED " + address, error || mode, badge);
      monitor.output(clock, "SCL · OLED " + address, error || monitor.clock, error ? undefined : monitor.clock);
      return device.render(options, live);
    });
  }
}
