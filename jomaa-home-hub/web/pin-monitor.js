import { componentFor, inputFor, rail, readSettings } from "/manage/circuit.js";
import { reachesHeader } from "./ui/board/power.js";
import { $, element } from "./ui/board/dom.js";
import { DisplayBus } from "./ui/board/display.js";
import { Signal } from "/debug/pico-pins.js";

const byte = (n) => "0x" + n.toString(16).padStart(2, "0").toUpperCase();
export const clickCount = (count) => `${count} ${count === 1 ? "click" : "clicks"}`;

export function clearMonitor(pins) {
  for (const id of ["pin-values", "screen-controls"]) $(id).replaceChildren();
  $("pin-transfers").hidden = true;
  for (const screen of document.querySelectorAll(".oled-pixels")) screen.hidden = true;
  for (const node of pins.values()) {
    delete node.dataset.sample;
    node.removeAttribute("aria-describedby");
  }
}

function pwmCommand(pin, { outputs: { pwm }, run }) {
  const name = "GP" + pin;
  const manual = pwm[pin] !== undefined;
  const field = Object.assign(element("input"), {
    ariaLabel: name + " duty percent",
    type: "number",
    value: pwm[pin] ?? "",
    placeholder: "0–100",
    required: true,
    min: 0,
    max: 100,
  });
  const label = element("label", (manual ? "Duty on " : "Override ") + name);
  label.append(field, " %");
  const reset = Object.assign(element("button", "Follow default"), { type: "button", hidden: !manual });
  reset.onclick = () => {
    delete pwm[pin];
    run();
  };
  const form = element("form");
  form.ariaLabel = name + " · PWM";
  form.onsubmit = (event) => {
    event.preventDefault();
    pwm[pin] = field.valueAsNumber;
    run();
  };
  form.append(label, element("button", "Send"), reset);
  return form;
}

function transfers(entries) {
  const container = $("pin-transfers");
  container.hidden = !entries.length;
  const log = entries.map(({ address, register, bytes }) =>
    element("code", `${byte(address)} · reg ${byte(register)} → ${bytes.map(byte).join(" ")}`),
  );
  container.querySelector("div").replaceChildren(...log);
}

export function renderMonitor(options) {
  const { parts, wiring, result, model, gpioFor, powerTarget, pins, outputs } = options;
  transfers(result.transfers);
  const clock = model.i2cHz / 1000 + " kHz";
  const channels = new Map();
  const drives = new Set();
  const record = (direction) => (pin, role, value, badge) => {
    if (!Number.isInteger(pin)) return;
    if (!channels.has(pin)) channels.set(pin, { group: element("div") });
    const channel = channels.get(pin);
    channel.badge ??= badge;
    const row = element("div", undefined, "pin-sample");
    row.dataset.direction = direction;
    row.append(element("b", "GP" + pin), element("small", direction), element("span", role), element("strong", value));
    channel.group.append(row);
  };
  const input = record("IN"),
    output = record("OUT");
  const { sensor, encoder } = wiring;
  if (sensor.enabled) {
    const { address, sda, scl } = sensor;
    const suffix = " · MCP9808 " + byte(address);
    const { raw, temperature } = result;
    const message = raw === null ? "No response" : temperature + " °C · " + options.rawText(result);
    input(sda, "SDA" + suffix, message, raw === null ? undefined : temperature + "°");
    output(scl, "SCL" + suffix, sda === null ? "Connect SDA" : clock, sda === null ? undefined : clock);
  }
  if (encoder.enabled) {
    const reading = result.encoder;
    for (const signal of [Signal.Clk, Signal.Dt, Signal.Sw]) {
      const level = reading?.[signal];
      const detail = signal === Signal.Sw ? clickCount(reading?.clicks) : "position " + reading?.position;
      const message = level === undefined ? "Waiting for encoder" : `Level ${level} · ${detail}`;
      input(encoder[signal], "Encoder · " + signal.toUpperCase(), message, level?.toString());
    }
  }
  if (result.strip) {
    const { gpio, color, pixels } = result.strip;
    output(gpio, "WS2815 · DIN", `${pixels} pixels · ${color}`, color);
  }
  for (const { pwm, tach, signalPercent, hz, inverted, rpm } of result.fans) {
    if (!drives.has(pwm)) {
      drives.add(pwm);
      const badge = signalPercent + "%";
      const text = [badge, hz / 1000 + " kHz", inverted && "inverted", outputs.pwm[pwm] !== undefined && "override"];
      output(pwm, "Fan PWM", text.filter(Boolean).join(" · "), badge);
    }
    if (tach)
      input(
        tach.gpio,
        "Tach reading",
        `${rpm} RPM · ${tach.pulses} pulses / ${tach.elapsedMilliseconds} ms`,
        rpm + " rpm",
      );
  }
  for (const { pwm, tach, reason } of options.undriven) {
    output(pwm, "Fan PWM", reason);
    input(tach, "Fan tach", "No pulses");
  }
  const screens = new DisplayBus();
  const powered = (part) =>
    [rail.sensorSupply, rail.ground].every((line) => reachesHeader(inputFor(part, line), powerTarget));
  const monitor = {
    display(part) {
      const gpio = (signal) => gpioFor(inputFor(part, signal));
      screens.add(part, gpio(Signal.Sda), gpio(Signal.Scl), readSettings(part).address, powered(part));
    },
    wiper(part) {
      const pin = gpioFor(inputFor(part, rail.analog));
      const { position } = readSettings(part);
      const volts = ((position * model.referenceVolts) / 100).toFixed(2) + " V";
      const connected = powered(part);
      input(
        pin,
        "ADC · Wiper",
        connected ? `${volts} · ${position}%` : "Connect 3V3 and GND",
        connected ? volts : undefined,
      );
    },
  };
  for (const part of parts) if (!part.hidden) componentFor(part)?.sample?.(monitor, part);
  $("screen-controls").replaceChildren(...screens.render(options, { output, clock }));

  const rows = [];
  for (const pin of [...channels.keys()].sort((a, b) => a - b)) {
    const { badge, group } = channels.get(pin);
    group.id = "pin-value-" + pin;
    const button = pins.get(pin);
    button.dataset.sample = badge ?? "—";
    button.setAttribute("aria-describedby", group.id);
    if (!options.readOnly && drives.has(pin)) group.append(pwmCommand(pin, options));
    rows.push(group);
  }
  if (!rows.length) rows.push(element("p", "Connect a component to a GPIO to see its signals."));
  $("pin-values").replaceChildren(...rows);
}
