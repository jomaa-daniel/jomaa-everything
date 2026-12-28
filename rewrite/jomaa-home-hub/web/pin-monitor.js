import { readSettings } from "/manage/circuit.js";
import { reachesHeader } from "./ui/board/power.js";
import { Signal, pinBus } from "/debug/pico-pins.js";

const element = (tag, text = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const hex = (value) => "0x" + value.toString(16).toUpperCase().padStart(2, "0");
const port = (part, kind) => part.querySelector(`[data-port][data-kind="${kind}"]`);

const drafts = new WeakMap();

export function clickCount(count) {
  return `${count} ${count === 1 ? "click" : "clicks"}`;
}

export function clearMonitor(pins) {
  for (const pin of pins.values()) {
    delete pin.dataset.sample;
    pin.removeAttribute("aria-describedby");
  }
  for (const display of document.querySelectorAll(".oled-pixels")) display.hidden = true;
  for (const id of ["pin-values", "screen-controls"]) document.getElementById(id).replaceChildren();
  document.getElementById("pin-transfers").hidden = true;
}

function action(label, send) {
  const button = element("button", label);
  button.type = "button";
  button.onclick = send;
  return button;
}

function fanCommand(container, fan, outputs, run) {
  const form = element("form");
  const gpio = fan.pwm;
  const duty = outputs.pwm[gpio];
  const name = "GP" + gpio + " · PWM";
  form.setAttribute("aria-label", name);
  const label = element("label", (duty === undefined ? "Override GP" : "Duty on GP") + gpio);
  const field = element("input");
  field.type = "number";
  field.min = "0";
  field.max = "100";
  field.required = true;
  field.placeholder = "0–100";
  field.value = duty ?? "";
  field.setAttribute("aria-label", "GP" + gpio + " duty percent");
  const send = element("button", "Send");
  const follow = action("Follow default", () => {
    delete outputs.pwm[gpio];
    run();
  });
  follow.hidden = duty === undefined;
  label.append(field, " %");
  form.append(label, send, follow);
  form.onsubmit = (event) => {
    event.preventDefault();
    outputs.pwm[gpio] = field.valueAsNumber;
    run();
  };
  container.append(form);
}

// Each display has its own monochrome framebuffer on the component drawing.
function paint(display, text) {
  const { width, height } = display;
  const ctx = display.getContext("2d");
  ctx.fillStyle = "#06101c";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#91eeff";
  ctx.font = "bold 12px monospace";
  ctx.textBaseline = "top";
  let fits = true;
  let x = 3,
    y = 2;
  for (const char of text) {
    const advance = ctx.measureText(char).width;
    if (char === "\n" || x + advance > width) {
      x = 3;
      y += 15;
    }
    if (y + 12 > height) {
      fits = false;
      break;
    }
    if (char !== "\n") {
      ctx.fillText(char, x, y);
      x += advance;
    }
  }
  const frame = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < frame.data.length; i += 4) {
    const lit = frame.data[i + 2] >= 128;
    frame.data[i] = lit ? 145 : 6;
    frame.data[i + 1] = lit ? 238 : 16;
    frame.data[i + 2] = lit ? 255 : 28;
  }
  ctx.putImageData(frame, 0, 0);
  return fits;
}

function screenCommand(container, part, model, route, fault, live, outputs, run, readOnly) {
  const display = part.querySelector(".oled-pixels");
  display.hidden = false;
  const message = outputs.screens[part.id];
  const text = message ?? live;
  const fits = paint(display, fault ? "" : text);
  const panel = element("section");
  panel.className = "screen-command";
  const heading = element("div");
  heading.className = "screen-info";
  heading.append(element("strong", model.model + " · " + route));
  const status = element(
    "small",
    fault ||
      (!fits
        ? "Text clipped to display"
        : message === undefined
          ? "Live readings"
          : text
            ? "Text sent"
            : "Screen cleared"),
  );
  status.setAttribute("role", "status");
  heading.append(status);
  if (fault) status.className = "warning";
  const preview = element("canvas");
  preview.width = display.width;
  preview.height = display.height;
  preview.getContext("2d").drawImage(display, 0, 0);
  preview.setAttribute("aria-label", fault || text || "Blank screen");
  panel.append(preview, heading);
  container.append(panel);
  if (readOnly) return;
  const field = element("textarea");
  field.setAttribute("aria-label", "Message for " + route);
  field.placeholder = "Type a message";
  field.value = drafts.get(part) ?? message ?? "";
  field.oninput = () => drafts.set(part, field.value);
  const send = (value) => {
    drafts.delete(part);
    if (value === undefined) delete outputs.screens[part.id];
    else outputs.screens[part.id] = value;
    run();
  };
  const buttons = element("div");
  buttons.className = "screen-actions";
  buttons.append(
    action("Send text", () => send(field.value)),
    action("Live readings", () => send(undefined)),
    action("Clear", () => send("")),
  );
  if (fault) {
    field.disabled = true;
    for (const button of buttons.children) button.disabled = true;
  }
  panel.append(field, buttons);
}

export function renderMonitor({
  result,
  wiring,
  active,
  driven,
  parts,
  pins,
  model,
  outputs,
  gpioFor,
  powerTarget,
  rawText,
  readOnly,
  run,
}) {
  const values = document.getElementById("pin-values");
  const screens = document.getElementById("screen-controls");
  const lines = new Map();
  function signal(gpio, direction, role, value, badge) {
    if (gpio === null) return;
    if (!lines.has(gpio)) lines.set(gpio, []);
    lines.get(gpio).push({ direction, role, value, badge });
  }
  const transfers = document.getElementById("pin-transfers");
  transfers.hidden = !result.transfers.length;
  transfers
    .querySelector("div")
    .replaceChildren(
      ...result.transfers.map(({ address, register, bytes }) =>
        element("code", hex(address) + " · reg " + hex(register) + " → " + bytes.map(hex).join(" ")),
      ),
    );
  const clock = model.i2cHz / 1000 + " kHz";
  const sensor = wiring.sensor;
  if (sensor.enabled) {
    const name = "MCP9808 " + hex(sensor.address);
    signal(
      sensor.sda,
      "IN",
      "SDA · " + name,
      result.raw === null ? "No response" : result.temperature + " °C · " + rawText(result),
      result.raw === null ? "—" : result.temperature + "°",
    );
    signal(
      sensor.scl,
      "OUT",
      "SCL · " + name,
      sensor.sda === null ? "Connect SDA" : clock,
      sensor.sda === null ? "—" : clock,
    );
  }
  const channels = new Map();
  if (wiring.encoder.enabled) {
    const reading = result.encoder;
    for (const pin of [Signal.Clk, Signal.Dt]) {
      signal(
        wiring.encoder[pin],
        "IN",
        "Encoder · " + pin.toUpperCase(),
        reading ? `Level ${reading[pin]} · position ${reading.position}` : "Waiting for encoder",
        reading ? String(reading[pin]) : "—",
      );
    }
    if (Number.isInteger(wiring.encoder.sw))
      signal(
        wiring.encoder.sw,
        "IN",
        "Encoder · SW",
        reading?.sw === undefined ? "Waiting for encoder" : `Level ${reading.sw} · ${clickCount(reading.clicks)}`,
        reading?.sw === undefined ? "—" : String(reading.sw),
      );
  }
  if (result.strip) {
    const { gpio, pixels, color } = result.strip;
    signal(gpio, "OUT", "WS2815 · DIN", `${pixels} pixels · ${color}`, color);
  }
  for (const fan of result.fans) {
    if (!channels.has(fan.pwm)) {
      channels.set(fan.pwm, fan);
      signal(
        fan.pwm,
        "OUT",
        "Fan PWM",
        fan.signalPercent +
          "% · " +
          fan.hz / 1000 +
          " kHz" +
          (fan.inverted ? " · inverted" : "") +
          (outputs.pwm[fan.pwm] !== undefined ? " · override" : ""),
        fan.signalPercent + "%",
      );
    }
    if (fan.tach) {
      const t = fan.tach;
      signal(
        t.gpio,
        "IN",
        "Tach reading",
        fan.rpm + " RPM · " + t.pulses + " pulses / " + t.elapsedMilliseconds + " ms",
        fan.rpm + " rpm",
      );
    }
  }
  for (const part of active) {
    if (driven.includes(part)) continue;
    const main = part.id === "fan-fields";
    const fault = part.querySelector(".sim-output")?.textContent;
    signal(main ? wiring.fan.pwm : gpioFor(port(part, Signal.Pwm)), "OUT", "Fan PWM", fault, "—");
    signal(main ? wiring.fan.tach : gpioFor(port(part, Signal.Tach)), "IN", "Fan tach", "No pulses", "—");
  }
  const powered = (part) =>
    reachesHeader(port(part, "3V3"), powerTarget) && reachesHeader(port(part, "GND"), powerTarget);
  const displays = [];
  for (const part of parts) {
    if (part.hidden) continue;
    if (part.dataset.kind === "pot") {
      const connected = powered(part);
      const level = readSettings(part).position;
      const volts = ((Number(level) * model.referenceVolts) / 100).toFixed(2) + " V";
      signal(
        gpioFor(port(part, "analog")),
        "IN",
        "ADC · Wiper",
        connected ? volts + " · " + level + "%" : "Connect 3V3 and GND",
        connected ? volts : "—",
      );
    }
    if (part.dataset.kind === "oled") {
      const sda = gpioFor(port(part, Signal.Sda)),
        scl = gpioFor(port(part, Signal.Scl));
      const address = readSettings(part).address;
      const fault = !powered(part)
        ? "Connect 3V3 and GND"
        : sda === null || scl === null
          ? "Connect SDA and SCL"
          : pinBus(sda) !== pinBus(scl)
            ? "Use the same I²C bus"
            : "";
      displays.push({ part, sda, scl, address, fault });
    }
  }
  const live = [
    result.temperature === null ? "No sensor" : result.temperature + " °C",
    ...result.fans.map((f) => "GP" + f.pwm + " " + f.percent + "% " + f.motorRpm + " RPM"),
  ].join("\n");
  for (const display of displays) {
    const { part, sda, scl, address } = display;
    const collision = displays.some(
      (other) =>
        other !== display && !other.fault && other.sda === sda && other.scl === scl && other.address === address,
    );
    const fault = display.fault || (collision ? "Address conflict · change one display address" : "");
    const route =
      (sda === null || scl === null ? "I²C" : "I²C" + pinBus(sda) + " GP" + sda + "/GP" + scl) + " · " + address;
    screenCommand(screens, part, model.oled, route, fault, live, outputs, run, readOnly);
    const text = outputs.screens[part.id];
    signal(
      sda,
      "OUT",
      "SDA · OLED " + address,
      fault || (text === undefined ? "Live readings" : text || "Clear"),
      fault ? "—" : "OLED",
    );
    signal(scl, "OUT", "SCL · OLED " + address, fault || clock, fault ? "—" : clock);
  }
  for (const [gpio, entries] of [...lines].sort(([a], [b]) => a - b)) {
    const group = element("div");
    group.id = "pin-value-" + gpio;
    const pin = pins.get(gpio);
    pin.dataset.sample = entries.find((entry) => entry.badge !== "—")?.badge ?? "—";
    pin.setAttribute("aria-describedby", group.id);
    for (const { direction, role, value } of entries) {
      const row = element("div");
      row.className = "pin-sample";
      row.dataset.direction = direction;
      row.append(
        element("b", "GP" + gpio),
        element("small", direction),
        element("span", role),
        element("strong", value),
      );
      group.append(row);
    }
    if (!readOnly && channels.has(gpio)) fanCommand(group, channels.get(gpio), outputs, run);
    values.append(group);
  }
  if (!lines.size) values.append(element("p", "Connect a component to a GPIO to see its signals."));
}
