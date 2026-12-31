import { element } from "./dom.js";
import { pinBus } from "/debug/pico-pins.js";

const drafts = new WeakMap();
const background = [6, 16, 28];
const foreground = [145, 238, 255];

// Both canvases display the same two-colour frame.
function draw(screen, message) {
  const { width, height } = screen;
  const ctx = screen.getContext("2d");
  ctx.fillStyle = "rgb(" + background.join(",") + ")";
  ctx.fillRect(0, 0, width, height);
  ctx.font = "bold 12px monospace";
  ctx.textBaseline = "top";
  ctx.fillStyle = "rgb(" + foreground.join(",") + ")";
  let x = 3,
    y = 2,
    clipped = false;
  for (const glyph of message) {
    const advance = ctx.measureText(glyph).width;
    if (glyph === "\n" || x + advance > width) {
      x = 3;
      y += 15;
    }
    if (y + 12 > height) {
      clipped = true;
      break;
    }
    if (glyph === "\n") continue;
    ctx.fillText(glyph, x, y);
    x += advance;
  }
  const frame = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < frame.data.length; i += 4) frame.data.set(frame.data[i + 2] >= 128 ? foreground : background, i);
  ctx.putImageData(frame, 0, 0);
  return clipped;
}

function commands({ part, label, error }, { outputs: { screens }, run }) {
  const input = Object.assign(element("textarea"), {
    disabled: !!error,
    ariaLabel: "Message for " + label,
    placeholder: "Type a message",
    value: drafts.get(part) ?? screens[part.id] ?? "",
  });
  input.oninput = () => drafts.set(part, input.value);
  const actions = element("div", undefined, "screen-actions");
  function add(title, send) {
    const button = Object.assign(element("button", title), { type: "button", disabled: !!error });
    button.onclick = () => {
      drafts.delete(part);
      const message = send();
      if (message === undefined) delete screens[part.id];
      else screens[part.id] = message;
      run();
    };
    actions.append(button);
  }
  add("Send text", () => input.value);
  add("Live readings", () => undefined);
  add("Clear", () => "");
  return [input, actions];
}

function panel(device, options, text, mode) {
  const { part, label, error } = device;
  const screen = part.querySelector(".oled-pixels");
  screen.hidden = false;
  const clipped = draw(screen, error ? "" : text);
  const preview = Object.assign(element("canvas"), {
    width: screen.width,
    height: screen.height,
    ariaLabel: error || text || "Blank screen",
  });
  preview.getContext("2d").drawImage(screen, 0, 0);
  const status = element("small", error || (clipped ? "Text clipped to display" : mode), error ? "warning" : "");
  status.setAttribute("role", "status");
  const info = element("div", undefined, "screen-info");
  info.append(element("strong", options.model.oled.model + " · " + label), status);
  const group = element("section", undefined, "screen-command");
  group.append(preview, info);
  if (!options.readOnly) group.append(...commands(device, options));
  return group;
}

export class DisplayBus {
  #devices = [];
  add(part, data, clock, address, powered) {
    const linked = data !== null && clock !== null;
    const bus = linked ? `I²C${pinBus(data)} GP${data}/GP${clock}` : "I²C";
    const device = { part, data, clock, address, powered, label: bus + " · " + address };
    if (!powered) device.error = "Connect 3V3 and GND";
    else if (!linked) device.error = "Connect SDA and SCL";
    else if (pinBus(data) !== pinBus(clock)) device.error = "Use the same I²C bus";
    else {
      const match = this.#devices.find(
        (other) => other.powered && data === other.data && clock === other.clock && address === other.address,
      );
      if (match) match.error = device.error = "Address conflict · change one display address";
    }
    this.#devices.push(device);
  }

  render(options, monitor) {
    const { temperature, fans } = options.result;
    const lines = [temperature === null ? "No sensor" : temperature + " °C"];
    for (const { pwm, percent, motorRpm } of fans) lines.push(`GP${pwm} ${percent}% ${motorRpm} RPM`);
    return this.#devices.map((device) => {
      const { part, address, data, clock, error } = device;
      const sent = options.outputs.screens[part.id];
      const live = sent === undefined;
      const caption = live ? "Live readings" : sent ? "Text sent" : "Screen cleared";
      monitor.output(
        data,
        "SDA · OLED " + address,
        error || (live ? caption : sent || "Clear"),
        error ? undefined : "OLED",
      );
      monitor.output(clock, "SCL · OLED " + address, error || monitor.clock, error ? undefined : monitor.clock);
      return panel(device, options, sent ?? lines.join("\n"), caption);
    });
  }
}
