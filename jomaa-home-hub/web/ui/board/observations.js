import { Signal, wiringParts } from "/debug/pico-pins.js";
import { Input, Output } from "/manage/wire-activity.js";

const pulsing = (value) => value > 0 && value < 100;
const pwm = (gpio) => [Signal.Pwm, gpio, Output];
const tach = (gpio) => [Signal.Tach, gpio, Input];
const button = (gpio) => [Signal.Gpio, gpio, Input];
const data = (gpio) => [Signal.Data, gpio, Output];
const transfer = ({ sda, scl }) => [
  [Signal.Sda, sda, Input],
  [Signal.Sda, sda, Output],
  [Signal.Scl, scl, Output],
];

function encoderChanges(pins, reading, rows) {
  const changes = [];
  for (const signal of [Signal.Clk, Signal.Dt, Signal.Sw]) {
    if (!Number.isInteger(pins[signal])) continue;
    const changed = ({ encoder }) =>
      encoder && (encoder[signal] !== reading[signal] || (signal === Signal.Sw && encoder.clicks !== reading.clicks));
    if (rows.some(changed)) changes.push([signal, pins[signal], Input]);
  }
  return changes;
}

export function wireObservations(selection, activity) {
  let fan, latest;
  const show = (lines, age = 0) => activity.confirm(lines, selection().catalog.signalActivityMilliseconds - age);
  function fanReport({ available, report, ageMilliseconds }) {
    const board = selection();
    if (!available || !board || board.virtual) return;
    const previous = fan?.bootId === report.bootId && fan;
    if (previous && previous.sequence >= report.sequence) return;
    fan = report;
    const lines = [];
    const switched = previous && previous.pausedByButton !== report.pausedByButton;
    const changed = previous && previous.appliedRevision !== report.appliedRevision;
    const control = board.applied?.button;
    if (switched && control && wiringParts[control.target] === wiringParts.fan) lines.push(button(control.gpio));
    if (switched || (report.appliedRevision !== null && (changed || pulsing(report.percentCurrent))))
      lines.push(pwm(report.gpio));
    if (report.tach?.pulses > 0) lines.push(tach(report.tach.gpio));
    show(lines, ageMilliseconds);
  }
  function samples({ samples, bootId, ageMilliseconds, leaseMilliseconds }, wiring) {
    const current = samples.at(-1);
    if (!current || ageMilliseconds >= leaseMilliseconds) return;
    const prior = latest?.bootId === bootId && latest.current;
    if (prior && prior.sequence >= current.sequence) return;
    latest = { bootId, current };
    const fresh = prior ? samples.filter((row) => row.sequence > prior.sequence) : samples;
    const window = prior ? [prior, ...fresh] : fresh;
    const lines = [];
    const { sensor, fan, encoder } = wiring;
    if (sensor.enabled && fresh.some((row) => row.raw != null && row.error == null)) lines.push(...transfer(sensor));
    if (fan.enabled && current.hz > 0 && pulsing(current.percent)) lines.push(pwm(fan.pwm));
    if (fan.enabled && current.edges != null && window.some((row) => row.edges != null && row.edges < current.edges))
      lines.push(tach(fan.tach));
    if (encoder.enabled && current.encoder) lines.push(...encoderChanges(encoder, current.encoder, window));
    show(lines, ageMilliseconds);
  }
  function simulation({ wiring, sensorPowered, encoderSteps, buttonClicks }, result) {
    const lines = sensorPowered && result.raw != null ? transfer(wiring.sensor) : [];
    for (const motor of result.fans) {
      if (pulsing(motor.signalPercent)) lines.push(pwm(motor.pwm));
      if (motor.tach?.pulses > 0) lines.push(tach(motor.tach.gpio));
    }
    if (result.encoder && encoderSteps)
      for (const pin of [Signal.Clk, Signal.Dt]) lines.push([pin, wiring.encoder[pin], Input]);
    if (result.encoder?.clicks) lines.push([Signal.Sw, wiring.encoder.sw, Input]);
    if (buttonClicks) lines.push(button(wiring.button.gpio));
    if (result.strip) lines.push(data(result.strip.gpio));
    show(lines);
  }
  return {
    fan: fanReport,
    capture: samples,
    simulation,
    strip: (strip) => show([data(strip.data)]),
    clearCapture() {
      latest = undefined;
    },
    reset() {
      fan = latest = undefined;
      activity.clear();
    },
  };
}
