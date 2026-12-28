import { $, element, rawText, setText } from "./dom.js";
import { clickCount } from "/manage/pin-monitor.js";
import { wiringParts } from "/debug/pico-pins.js";
const pin = (gpio) => (gpio === null ? "unconnected" : "GP" + gpio);
const prefix = (label) => ({ pin: (number) => label + " " + pin(number), level: (value) => label + " " + value });
const clk = prefix("CLK"),
  dt = prefix("DT"),
  sw = prefix("SW");

function plot(target, rows, read, min, max, style, bars = false) {
  const first = rows[0].elapsed;
  const span = rows.at(-1).elapsed - first || 1;
  const points = [];
  let sequence;
  for (const sample of rows) {
    const value = read(sample);
    if (value === null) {
      sequence = undefined;
      continue;
    }
    const x = 4 + (412 * (sample.elapsed - first)) / span;
    const y = max === min ? 48 : 88 - (80 * (value - min)) / (max - min);
    const command = sequence === sample.sequence - 1 ? "L" : "M";
    points.push(bars ? "M" + x + ",88 V" + y : command + x + "," + y + " h0");
    sequence = sample.sequence;
  }
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("class", style);
  path.setAttribute("d", points.join(""));
  target.append(path);
}

function streamWiring(selection, reading) {
  const { sensor, fan, encoder } = selection.applied;
  const describe = (id, group, part, terminals) => {
    $(id + "-stream").hidden = !selection.reportedBoard.supports(part);
    setText("debug-" + id + "-pins", group.enabled ? terminals.join(" / ") : "Not configured");
  };
  describe("sensor", sensor, wiringParts.sensor, [
    "I²C" + sensor.bus,
    "0x" + sensor.address.toString(16),
    "SDA " + pin(sensor.sda),
    "SCL " + pin(sensor.scl),
  ]);
  describe("fan", fan, wiringParts.fan, ["PWM " + pin(fan.pwm), "tach " + pin(fan.tach)]);
  const terminals = [clk.pin(encoder.clk), dt.pin(encoder.dt)];
  if (encoder.sw !== undefined) terminals.push(sw.pin(encoder.sw));
  describe("encoder", encoder, wiringParts.encoder, terminals);
  setText("debug-encoder-position", encoder.enabled ? "Position " + (reading?.position ?? "—") : "");
  const levels = reading ? [clk.level(reading.clk), dt.level(reading.dt)] : [];
  if (reading?.sw !== undefined) levels.push(sw.level(reading.sw) + " · " + clickCount(reading.clicks));
  setText("debug-encoder-levels", levels.join(" / "));
}
function temperature(rows, last) {
  const values = rows.flatMap((sample) => (sample.celsius === null ? [] : [sample.celsius]));
  const current = last.celsius === null ? "Waiting for a reading" : last.celsius.toFixed(2) + " °C";
  setText("debug-temperature", last.error ?? current);
  const caption = ["Ambient register", rawText(last)];
  if (values.length) {
    const lo = Math.min(...values),
      hi = Math.max(...values);
    caption.push(lo.toFixed(2) + " to " + hi.toFixed(2) + " °C");
    plot($("sensor-plot"), rows, (item) => item.celsius, lo, hi, "temperature");
  }
  setText("debug-register", caption.join(" · "));
}
function fanReadings(rows, last, rpm) {
  const { percent, hz, edges, level } = last;
  setText("debug-duty", percent === null ? "Waiting for PWM" : percent + "% duty · " + hz + " Hz");
  const details = [(rpm ?? "—") + " RPM", edges + " edges since boot", level ? "high" : "low"];
  setText("debug-rpm", edges === null ? "Tach not connected" : details.join(" · "));
  const peak = rows.reduce((highest, sample) => Math.max(highest, sample.pulses ?? 0), 1);
  const chart = $("fan-plot");
  plot(chart, rows, (row) => row.pulses, 0, peak, "edges", true);
  plot(chart, rows, (row) => row.percent, 0, 100, "duty");
}
function tableRow(sample) {
  const { sequence, elapsed, celsius, percent, hz, pulses, level, encoder } = sample;
  const duty = percent === null ? null : percent + "%";
  const state = encoder ? [encoder.clk, encoder.dt].join(" / ") : null;
  const cells = [
    sequence,
    elapsed,
    rawText(sample),
    celsius,
    duty,
    hz,
    pulses,
    level,
    encoder?.position,
    state,
    encoder?.sw,
    encoder?.clicks,
  ];
  const row = element("tr");
  row.append(...cells.map((value) => element("td", value ?? "—")));
  return row;
}
function withPulses(samples) {
  let prior = null;
  const rows = [];
  for (const sample of samples) {
    const { edges } = sample;
    const measurable = prior !== null && edges !== null && edges >= prior;
    rows.push({ ...sample, pulses: measurable ? edges - prior : null });
    prior = edges;
  }
  return rows;
}

export function showSamples(data, selection) {
  const { samples, skipped, ageMilliseconds, leaseMilliseconds, sampleMilliseconds } = data;
  const latest = samples.at(-1);
  const stale = !!latest && ageMilliseconds >= leaseMilliseconds;
  const live = stale ? "Stream interrupted. Showing the last received samples." : "Receiving samples from the Pico";
  setText(
    "debug-state",
    latest ? live : "Waiting for the Pico. Debug support requires a USB image with live readings.",
  );
  $("debug-state").classList.toggle("warning", stale);
  streamWiring(selection, latest?.encoder);
  for (const id of ["sensor-plot", "fan-plot", "debug-rows"]) $(id).replaceChildren();
  const { sensor, fan } = selection.applied;
  $("fan-key").hidden = !fan.enabled || latest?.edges == null;
  if (!latest || !sensor.enabled) {
    setText("debug-temperature", "");
    setText("debug-register", "");
  }
  if (!latest || !fan.enabled) {
    setText("debug-duty", "");
    setText("debug-rpm", "");
  }
  if (!latest) return setText("debug-stats", "");
  const rows = withPulses(samples);
  if (sensor.enabled) temperature(rows, latest);
  if (fan.enabled) fanReadings(rows, latest, data.rpm);
  const elapsed = latest.elapsed - rows[0].elapsed;
  const rate = elapsed ? (((rows.length - 1) * 1000) / elapsed).toFixed(1) : "—";
  const summary = [
    rate + " samples/s",
    "target " + sampleMilliseconds + " ms",
    rows.length + " samples",
    skipped + " skipped",
    ageMilliseconds + " ms since upload",
  ];
  setText("debug-stats", summary.join(" · "));
  if ($("debug-details").open) $("debug-rows").replaceChildren(...rows.map(tableRow).reverse());
}
