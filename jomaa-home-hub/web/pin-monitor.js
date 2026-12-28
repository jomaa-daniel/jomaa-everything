import { componentFor, rail, readSettings } from "/manage/circuit.js";
import { reachesHeader } from "./ui/board/power.js";
import { $, element } from "./ui/board/dom.js";
import { DisplayBus } from "./ui/board/display.js";
import { Signal } from "/debug/pico-pins.js";

const EMPTY = "—";
const byte = (value) => "0x" + value.toString(16).toUpperCase().padStart(2, "0");
export const clickCount = (count) => count + (count === 1 ? " click" : " clicks");

export function clearMonitor(pins) {
  $("pin-values").replaceChildren();
  $("screen-controls").replaceChildren();
  $("pin-transfers").hidden = true;
  document.querySelectorAll(".oled-pixels").forEach((display) => {
    display.hidden = true;
  });
  pins.forEach((pin) => {
    pin.removeAttribute("data-sample");
    pin.removeAttribute("aria-describedby");
  });
}

class Channel {
  samples = [];
  constructor(pin) {
    this.pin = pin;
    this.name = "GP" + pin;
  }
  add(direction, role, value, badge = EMPTY) {
    this.samples.push({ direction, role, value, badge });
  }
  #command({ outputs, run }) {
    const { pwm } = outputs;
    const value = pwm[this.pin];
    const automatic = value === undefined;
    const field = Object.assign(element("input"), {
      type: "number",
      min: 0,
      max: 100,
      placeholder: "0–100",
      required: true,
      value: value ?? "",
    });
    field.setAttribute("aria-label", this.name + " duty percent");
    const label = element("label", (automatic ? "Override " : "Duty on ") + this.name);
    label.append(field, " %");
    const follow = Object.assign(element("button", "Follow default"), { type: "button", hidden: automatic });
    follow.onclick = () => {
      delete pwm[this.pin];
      run();
    };
    const form = element("form");
    form.setAttribute("aria-label", this.name + " · PWM");
    form.append(label, element("button", "Send"), follow);
    form.onsubmit = (event) => {
      event.preventDefault();
      pwm[this.pin] = field.valueAsNumber;
      run();
    };
    return form;
  }
  #sample({ direction, role, value }) {
    const row = Object.assign(element("div"), { className: "pin-sample" });
    row.dataset.direction = direction;
    for (const [tag, text] of [
      ["b", this.name],
      ["small", direction],
      ["span", role],
      ["strong", value],
    ])
      row.append(element(tag, text));
    return row;
  }
  view(options) {
    const group = Object.assign(element("div"), { id: "pin-value-" + this.pin });
    group.append(...this.samples.map((entry) => this.#sample(entry)));
    const button = options.pins.get(this.pin);
    button.dataset.sample = this.samples.find((entry) => entry.badge !== EMPTY)?.badge ?? EMPTY;
    button.setAttribute("aria-describedby", group.id);
    if (this.canOverride && !options.readOnly) group.append(this.#command(options));
    return group;
  }
}

class Monitor {
  #lines = new Map();
  #displays = new DisplayBus();
  constructor(options) {
    this.options = options;
    this.clock = options.model.i2cHz / 1000 + " kHz";
  }
  channel(gpio) {
    if (!Number.isInteger(gpio)) return;
    if (!this.#lines.has(gpio)) this.#lines.set(gpio, new Channel(gpio));
    return this.#lines.get(gpio);
  }
  input(gpio, ...reading) {
    this.channel(gpio)?.add("IN", ...reading);
  }
  output(gpio, ...reading) {
    this.channel(gpio)?.add("OUT", ...reading);
  }
  sensor({ address, sda, scl }) {
    const { result, rawText } = this.options;
    const device = " · MCP9808 " + byte(address);
    if (result.raw === null) this.input(sda, "SDA" + device, "No response");
    else this.input(sda, "SDA" + device, result.temperature + " °C · " + rawText(result), result.temperature + "°");
    const active = sda !== null;
    this.output(scl, "SCL" + device, active ? this.clock : "Connect SDA", active ? this.clock : undefined);
  }
  encoder(connection) {
    const reading = this.options.result.encoder;
    const line = (pin, detail) => {
      const level = reading?.[pin];
      const value = level === undefined ? "Waiting for encoder" : "Level " + level + " · " + detail();
      this.input(connection[pin], "Encoder · " + pin.toUpperCase(), value, level?.toString());
    };
    for (const pin of [Signal.Clk, Signal.Dt]) line(pin, () => "position " + reading.position);
    if (Number.isInteger(connection.sw)) line(Signal.Sw, () => clickCount(reading.clicks));
  }
  fan({ pwm, tach, signalPercent, hz, inverted, rpm }) {
    const channel = this.channel(pwm);
    if (channel && !channel.canOverride) {
      channel.canOverride = true;
      const label = signalPercent + "%";
      const detail = [label, hz / 1000 + " kHz"];
      if (inverted) detail.push("inverted");
      if (this.options.outputs.pwm[pwm] !== undefined) detail.push("override");
      this.output(pwm, "Fan PWM", detail.join(" · "), label);
    }
    if (tach) {
      const description = rpm + " RPM · " + tach.pulses + " pulses / " + tach.elapsedMilliseconds + " ms";
      this.input(tach.gpio, "Tach reading", description, rpm + " rpm");
    }
  }
  #port(part, signal) {
    return part.querySelector('[data-port][data-kind="' + signal + '"]');
  }
  #powered(part) {
    return [rail.sensorSupply, rail.ground].every((line) =>
      reachesHeader(this.#port(part, line), this.options.powerTarget),
    );
  }
  display(part) {
    const gpio = (signal) => this.options.gpioFor(this.#port(part, signal));
    this.#displays.add(part, gpio(Signal.Sda), gpio(Signal.Scl), readSettings(part).address, this.#powered(part));
  }
  wiper(part) {
    const gpio = this.options.gpioFor(this.#port(part, rail.analog));
    const { position } = readSettings(part);
    const volts = ((Number(position) * this.options.model.referenceVolts) / 100).toFixed(2) + " V";
    const label = "ADC · Wiper";
    if (this.#powered(part)) this.input(gpio, label, volts + " · " + position + "%", volts);
    else this.input(gpio, label, "Connect 3V3 and GND");
  }
  render() {
    const { wiring, result, parts, undriven } = this.options;
    if (wiring.sensor.enabled) this.sensor(wiring.sensor);
    if (wiring.encoder.enabled) this.encoder(wiring.encoder);
    if (result.strip) {
      const { gpio, color, pixels } = result.strip;
      this.output(gpio, "WS2815 · DIN", pixels + " pixels · " + color, color);
    }
    result.fans.forEach((fan) => this.fan(fan));
    for (const { pwm, tach, reason } of undriven) {
      this.output(pwm, "Fan PWM", reason);
      this.input(tach, "Fan tach", "No pulses");
    }
    for (const part of parts) if (!part.hidden) componentFor(part)?.sample?.(this, part);
    $("screen-controls").replaceChildren(...this.#displays.render(this.options, this));
    const rows = [...this.#lines.values()].sort((a, b) => a.pin - b.pin).map((channel) => channel.view(this.options));
    if (!rows.length) rows.push(element("p", "Connect a component to a GPIO to see its signals."));
    $("pin-values").replaceChildren(...rows);
  }
}

export function renderMonitor(options) {
  const transfers = $("pin-transfers");
  const log = options.result.transfers.map(({ address, register, bytes }) => {
    const command = byte(address) + " · reg " + byte(register);
    return element("code", command + " → " + bytes.map(byte).join(" "));
  });
  transfers.hidden = log.length === 0;
  transfers.querySelector("div").replaceChildren(...log);
  new Monitor(options).render();
}
