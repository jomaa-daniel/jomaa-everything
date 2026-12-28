import { Signal, wiringParts } from "/debug/pico-pins.js";
import { Input, Output } from "/manage/wire-activity.js";

class Signals {
  lines = [];
  input(signal, gpio) {
    this.lines.push([signal, gpio, Input]);
  }
  output(signal, gpio) {
    this.lines.push([signal, gpio, Output]);
  }
  transfer({ sda, scl }) {
    this.input(Signal.Sda, sda);
    this.output(Signal.Sda, sda);
    this.output(Signal.Scl, scl);
  }
  fan({ signalPercent, pwm, tach }) {
    if (pulsing(signalPercent)) this.output(Signal.Pwm, pwm);
    if (tach?.pulses > 0) this.input(Signal.Tach, tach.gpio);
  }
  encoder(pins, latest, samples) {
    for (const sample of samples) {
      const levels = sample.encoder;
      if (!levels) continue;
      if (levels.clk !== latest.clk) this.input(Signal.Clk, pins.clk);
      if (levels.dt !== latest.dt) this.input(Signal.Dt, pins.dt);
      if (Number.isInteger(pins.sw) && (levels.sw !== latest.sw || levels.clicks !== latest.clicks))
        this.input(Signal.Sw, pins.sw);
    }
  }
}
const pulsing = (percent) => percent > 0 && percent < 100;

export function wireObservations(selection, activity) {
  let fanReport, capture;
  function commit(signals, age = 0) {
    const duration = selection().catalog.signalActivityMilliseconds - age;
    activity.confirm(signals.lines, duration);
  }
  function observeFan({ report, available, ageMilliseconds }) {
    const board = selection();
    if (!board || board.virtual || !available) return;
    const before = fanReport?.bootId === report.bootId ? fanReport : null;
    if (before && before.sequence >= report.sequence) return;
    fanReport = report;
    const lines = new Signals();
    const changed = before && before.pausedByButton !== report.pausedByButton;
    const button = board.applied?.button;
    if (changed && button && wiringParts[button.target] === wiringParts.fan) lines.input(Signal.Gpio, button.gpio);
    const applied = report.appliedRevision;
    const revised = before && before.appliedRevision !== applied;
    if (changed || (applied !== null && (pulsing(report.percentCurrent) || revised)))
      lines.output(Signal.Pwm, report.gpio);
    if (report.tach?.pulses > 0) lines.input(Signal.Tach, report.tach.gpio);
    commit(lines, ageMilliseconds);
  }
  function observeCapture({ bootId, samples, ageMilliseconds, leaseMilliseconds }, { sensor, fan, encoder }) {
    if (!samples.length || ageMilliseconds >= leaseMilliseconds) return;
    const current = samples.at(-1);
    const prior = capture?.bootId === bootId ? capture.sample : null;
    if (prior && current.sequence <= prior.sequence) return;
    capture = { bootId, sample: current };
    const added = prior ? samples.filter((row) => row.sequence > prior.sequence) : samples;
    const transitions = prior ? [prior, ...added] : added;
    const lines = new Signals();
    if (sensor.enabled && added.some((row) => row.raw != null && row.error == null)) lines.transfer(sensor);
    if (fan.enabled) {
      if (current.hz > 0 && pulsing(current.percent)) lines.output(Signal.Pwm, fan.pwm);
      if (current.edges != null && transitions.some((row) => row.edges != null && row.edges < current.edges))
        lines.input(Signal.Tach, fan.tach);
    }
    if (encoder.enabled && current.encoder) lines.encoder(encoder, current.encoder, transitions);
    commit(lines, ageMilliseconds);
  }
  function observeSimulation(body, result) {
    const lines = new Signals();
    const { sensor, encoder, button } = body.wiring;
    if (body.sensorPowered && result.raw != null) lines.transfer(sensor);
    for (const fan of result.fans) lines.fan(fan);
    if (result.encoder && body.encoderSteps) {
      lines.input(Signal.Clk, encoder.clk);
      lines.input(Signal.Dt, encoder.dt);
    }
    if (result.encoder?.clicks) lines.input(Signal.Sw, encoder.sw);
    if (body.buttonClicks) lines.input(Signal.Gpio, button.gpio);
    if (result.strip) lines.output(Signal.Data, result.strip.gpio);
    commit(lines);
  }
  return {
    fan: observeFan,
    capture: observeCapture,
    simulation: observeSimulation,
    clearCapture() {
      capture = undefined;
    },
    reset() {
      fanReport = capture = undefined;
      activity.clear();
    },
    strip(strip) {
      const lines = new Signals();
      lines.output(Signal.Data, strip.data);
      commit(lines);
    },
  };
}
