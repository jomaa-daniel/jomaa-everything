import { Signal, wiringParts } from "/debug/pico-pins.js";
import { Input, Output } from "/manage/wire-activity.js";
export function wireObservations(selection, activity) {
  let fanObservation = null;
  let captureObservation = null;

  function resetActivity() {
    fanObservation = captureObservation = null;
    activity.clear();
  }

  function confirmActivity(observations, age = 0) {
    activity.confirm(observations, selection().catalog.signalActivityMilliseconds - age);
  }

  function observeFan(fan) {
    if (!selection() || selection().virtual || !fan.available) return;
    const report = fan.report;
    const previous = fanObservation;
    const sameBoot = previous?.bootId === report.bootId;
    if (sameBoot && previous.sequence >= report.sequence) return;
    fanObservation = report;
    const observed = [];
    const applied = report.appliedRevision;
    const button = selection().applied?.button;
    const toggled = sameBoot && report.pausedByButton !== previous.pausedByButton;
    if (button && wiringParts[button.target] === wiringParts.fan && toggled)
      observed.push([Signal.Gpio, button.gpio, Input]);
    if (
      toggled ||
      (applied !== null &&
        ((report.percentCurrent > 0 && report.percentCurrent < 100) ||
          (sameBoot && applied !== previous.appliedRevision)))
    )
      observed.push([Signal.Pwm, report.gpio, Output]);
    if (report.tach?.pulses > 0) observed.push([Signal.Tach, report.tach.gpio, Input]);
    confirmActivity(observed, fan.ageMilliseconds);
  }

  function observeCapture(data, wiring) {
    const rows = data.samples;
    const last = rows.at(-1);
    if (!last || data.ageMilliseconds >= data.leaseMilliseconds) return;
    const previous = captureObservation?.bootId === data.bootId ? captureObservation.last : null;
    if (previous?.sequence >= last.sequence) return;
    captureObservation = { bootId: data.bootId, last };
    const fresh = rows.filter((row) => !previous || row.sequence > previous.sequence);
    const observedRows = previous ? [previous, ...fresh] : fresh;
    const observed = [];
    const { sensor, fan, encoder } = wiring;
    if (sensor.enabled && fresh.some((row) => row.raw != null && row.error == null))
      observed.push(
        [Signal.Sda, sensor.sda, Input],
        [Signal.Sda, sensor.sda, Output],
        [Signal.Scl, sensor.scl, Output],
      );
    if (fan.enabled && last.hz > 0 && last.percent > 0 && last.percent < 100)
      observed.push([Signal.Pwm, fan.pwm, Output]);
    if (fan.enabled && last.edges != null && observedRows.some((row) => row.edges != null && row.edges < last.edges))
      observed.push([Signal.Tach, fan.tach, Input]);
    if (encoder.enabled && last.encoder) {
      const levels = observedRows.flatMap(({ encoder }) => (encoder ? [encoder] : []));
      for (const signal of [Signal.Clk, Signal.Dt])
        if (levels.some((level) => level[signal] !== last.encoder[signal]))
          observed.push([signal, encoder[signal], Input]);
      if (
        Number.isInteger(encoder.sw) &&
        levels.some((level) => level.sw !== last.encoder.sw || level.clicks !== last.encoder.clicks)
      )
        observed.push([Signal.Sw, encoder.sw, Input]);
    }
    confirmActivity(observed, data.ageMilliseconds);
  }

  function observeSimulation(body, result) {
    const observed = [];
    if (body.sensorPowered && result.raw != null)
      observed.push(
        [Signal.Sda, body.wiring.sensor.sda, Input],
        [Signal.Sda, body.wiring.sensor.sda, Output],
        [Signal.Scl, body.wiring.sensor.scl, Output],
      );
    for (const fan of result.fans) {
      if (fan.signalPercent > 0 && fan.signalPercent < 100) observed.push([Signal.Pwm, fan.pwm, Output]);
      if (fan.tach?.pulses > 0) observed.push([Signal.Tach, fan.tach.gpio, Input]);
    }
    if (result.encoder && body.encoderSteps)
      observed.push([Signal.Clk, body.wiring.encoder.clk, Input], [Signal.Dt, body.wiring.encoder.dt, Input]);
    if (result.encoder?.clicks) observed.push([Signal.Sw, body.wiring.encoder.sw, Input]);
    if (body.buttonClicks) observed.push([Signal.Gpio, body.wiring.button.gpio, Input]);
    if (result.strip) observed.push([Signal.Data, result.strip.gpio, Output]);
    confirmActivity(observed);
  }
  return {
    fan: observeFan,
    capture: observeCapture,
    simulation: observeSimulation,
    reset: resetActivity,
    clearCapture() {
      captureObservation = null;
    },
    strip(strip) {
      confirmActivity([[Signal.Data, strip.data, Output]]);
    },
  };
}
