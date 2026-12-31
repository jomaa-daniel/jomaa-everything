import { componentFor, inputFor, rail, readSettings } from "/manage/circuit.js";
import { reachesHeader } from "./ui/board/power.js";
import { $, element } from "./ui/board/dom.js";
import { DisplayBus } from "./ui/board/display.js";
import { Signal, wiringParts } from "/debug/pico-pins.js";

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

function pinReadings(options) {
  const channels = new Map();
  const record = (direction) => (pin, role, value, badge, command) => {
    if (!Number.isInteger(pin)) return;
    if (!channels.has(pin)) channels.set(pin, { group: element("div") });
    const channel = channels.get(pin);
    // Several fans may share one PWM output.
    if (command && channel.command) return;
    channel.command ??= command;
    channel.badge ??= badge;
    const row = element("div", undefined, "pin-sample");
    row.dataset.direction = direction;
    row.append(element("b", "GP" + pin), element("small", direction), element("span", role), element("strong", value));
    channel.group.append(row);
  };
  function render() {
    const rows = [];
    for (const pin of [...channels.keys()].sort((a, b) => a - b)) {
      const { badge, command, group } = channels.get(pin);
      group.id = "pin-value-" + pin;
      const button = options.pins.get(pin);
      button.dataset.sample = badge ?? "—";
      button.setAttribute("aria-describedby", group.id);
      if (command && !options.readOnly) group.append(command(pin, options));
      rows.push(group);
    }
    if (!rows.length) rows.push(element("p", "Connect a component to a GPIO to see its signals."));
    $("pin-values").replaceChildren(...rows);
  }
  return { input: record("IN"), output: record("OUT"), clock: options.model.i2cHz / 1000 + " kHz", render };
}

function boardSignals({ wiring, result, rawText }, { input, output, clock }) {
  const { sensor, encoder } = wiring;
  if (sensor.enabled) {
    const suffix = " · MCP9808 " + byte(sensor.address);
    const responding = result.raw !== null;
    const value = responding ? result.temperature + " °C · " + rawText(result) : "No response";
    input(sensor.sda, "SDA" + suffix, value, responding ? result.temperature + "°" : undefined);
    const rate = sensor.sda === null ? undefined : clock;
    output(sensor.scl, "SCL" + suffix, rate ?? "Connect SDA", rate);
  }
  if (encoder.enabled) encoderSignals(encoder, result.encoder, input);
  if (result.strip) {
    const { gpio, color, pixels } = result.strip;
    output(gpio, "WS2815 · DIN", `${pixels} pixels · ${color}`, color);
  }
}

function encoderSignals(encoder, reading, input) {
  for (const signal of wiringParts.encoder.signals) {
    const role = "Encoder · " + signal.toUpperCase();
    const level = reading?.[signal];
    if (level === undefined) input(encoder[signal], role, "Waiting for encoder");
    else {
      const detail = signal === Signal.Sw ? clickCount(reading.clicks) : "position " + reading.position;
      input(encoder[signal], role, `Level ${level} · ${detail}`, String(level));
    }
  }
}

function fans({ result, outputs, undriven }, { input, output }) {
  for (const { pwm, tach, signalPercent, hz, inverted, rpm } of result.fans) {
    const badge = signalPercent + "%";
    const text = [badge, hz / 1000 + " kHz"];
    if (inverted) text.push("inverted");
    if (outputs.pwm[pwm] !== undefined) text.push("override");
    output(pwm, "Fan PWM", text.join(" · "), badge, pwmCommand);
    if (tach) {
      const sample = `${rpm} RPM · ${tach.pulses} pulses / ${tach.elapsedMilliseconds} ms`;
      input(tach.gpio, "Tach reading", sample, rpm + " rpm");
    }
  }
  for (const { pwm, tach, reason } of undriven) {
    output(pwm, "Fan PWM", reason);
    input(tach, "Fan tach", "No pulses");
  }
}

function peripherals(options, readings) {
  const { parts, gpioFor, powerTarget, model } = options;
  const { input } = readings;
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
      if (!powered(part)) return input(pin, "ADC · Wiper", "Connect 3V3 and GND");
      const { position } = readSettings(part);
      const volts = ((position * model.referenceVolts) / 100).toFixed(2) + " V";
      input(pin, "ADC · Wiper", `${volts} · ${position}%`, volts);
    },
  };
  for (const part of parts) if (!part.hidden) componentFor(part)?.sample?.(monitor, part);
  $("screen-controls").replaceChildren(...screens.render(options, readings));
}

export function renderMonitor(options) {
  transfers(options.result.transfers);
  const readings = pinReadings(options);
  boardSignals(options, readings);
  fans(options, readings);
  peripherals(options, readings);
  readings.render();
}
