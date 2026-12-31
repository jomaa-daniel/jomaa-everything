import { $, element, rawText, setText } from "./dom.js";
import { clickCount } from "/manage/pin-monitor.js";
import { wiringParts, Signal } from "/debug/pico-pins.js";

const pin = (gpio) => (gpio === null ? "unconnected" : "GP" + gpio);
const line = (x, y, continuous) => (continuous ? "L" : "M") + x + "," + y + " h0";
const bar = (x, y) => `M${x},88 V${y}`;

function graph(samples) {
  const first = samples[0].elapsed;
  const duration = samples.at(-1).elapsed - first;
  function plot(node, style, read, low, high, draw = line) {
    let d = "",
      previous;
    for (const row of samples) {
      const value = read(row);
      if (value === null) {
        previous = undefined;
        continue;
      }
      const x = 4 + (412 * (row.elapsed - first)) / (duration || 1);
      const y = low === high ? 48 : 88 - (80 * (value - low)) / (high - low);
      d += draw(x, y, row.sequence === previous + 1);
      previous = row.sequence;
    }
    const path = document.createElementNS(node.namespaceURI, "path");
    path.setAttribute("d", d);
    path.classList.add(style);
    node.append(path);
  }
  return { plot, rate: duration ? (((samples.length - 1) * 1000) / duration).toFixed(1) : "—" };
}

function showWiring({ applied, reportedBoard }, reading) {
  const { sensor, fan, encoder } = applied;
  function describe(stream, output, part, fields) {
    stream.hidden = !reportedBoard.supports(part);
    output.textContent = part.active(applied) ? fields.join(" / ") : "Not configured";
  }
  describe($("sensor-stream"), $("debug-sensor-pins"), wiringParts.sensor, [
    "I²C" + sensor.bus,
    "0x" + sensor.address.toString(16),
    "SDA " + pin(sensor.sda),
    "SCL " + pin(sensor.scl),
  ]);
  describe($("fan-stream"), $("debug-fan-pins"), wiringParts.fan, ["PWM " + pin(fan.pwm), "tach " + pin(fan.tach)]);
  const contacts = (connection) =>
    [Signal.Clk, Signal.Dt, Signal.Sw].filter((signal) => connection[signal] !== undefined);
  const labels = contacts(encoder).map((signal) => signal.toUpperCase() + " " + pin(encoder[signal]));
  describe($("encoder-stream"), $("debug-encoder-pins"), wiringParts.encoder, labels);
  setText("debug-encoder-position", encoder.enabled ? "Position " + (reading?.position ?? "—") : "");
  const levels = reading
    ? contacts(reading).map((signal) => {
        const count = signal === Signal.Sw ? " · " + clickCount(reading.clicks) : "";
        return signal.toUpperCase() + " " + reading[signal] + count;
      })
    : [];
  setText("debug-encoder-levels", levels.join(" / "));
}

function sensorReadings(rows, plot) {
  const last = rows.at(-1);
  const degrees = last.celsius === null ? "Waiting for a reading" : last.celsius.toFixed(2) + " °C";
  setText("debug-temperature", last.error ?? degrees);
  const values = rows.map((sample) => sample.celsius).filter((value) => value !== null);
  let caption = "Ambient register · " + rawText(last);
  if (values.length) {
    const min = Math.min(...values),
      max = Math.max(...values);
    caption += ` · ${min.toFixed(2)} to ${max.toFixed(2)} °C`;
    plot($("sensor-plot"), "temperature", (row) => row.celsius, min, max);
  }
  setText("debug-register", caption);
}

function motorReadings(rows, plot, rpm) {
  const { edges, percent, hz, level } = rows.at(-1);
  setText("debug-duty", percent === null ? "Waiting for PWM" : `${percent}% duty · ${hz} Hz`);
  const tach = `${rpm ?? "—"} RPM · ${edges} edges since boot · ${level ? "high" : "low"}`;
  setText("debug-rpm", edges === null ? "Tach not connected" : tach);
  const max = Math.max(1, ...rows.map((sample) => sample.pulses ?? 0));
  plot($("fan-plot"), "edges", (row) => row.pulses, 0, max, bar);
  plot($("fan-plot"), "duty", (row) => row.percent, 0, 100);
}

function details(sample) {
  const { encoder, percent } = sample;
  const row = element("tr");
  const values = [
    sample.sequence,
    sample.elapsed,
    rawText(sample),
    sample.celsius,
    percent === null ? null : percent + "%",
    sample.hz,
    sample.pulses,
    sample.level,
    encoder?.position,
    encoder && `${encoder.clk} / ${encoder.dt}`,
    encoder?.sw,
    encoder?.clicks,
  ];
  for (const value of values) row.insertCell().textContent = value ?? "—";
  return row;
}

export function showSamples(
  { samples, skipped, ageMilliseconds, leaseMilliseconds, sampleMilliseconds, rpm },
  selection,
) {
  const current = samples.at(-1);
  const stale = !!current && ageMilliseconds >= leaseMilliseconds;
  $("debug-state").classList.toggle("warning", stale);
  const status = stale ? "Stream interrupted. Showing the last received samples." : "Receiving samples from the Pico";
  setText(
    "debug-state",
    current ? status : "Waiting for the Pico. Debug support requires a USB image with live readings.",
  );
  showWiring(selection, current?.encoder);
  for (const id of ["debug-rows", "sensor-plot", "fan-plot"]) $(id).replaceChildren();
  const { sensor, fan } = selection.applied;
  $("fan-key").hidden = current?.edges == null || !fan.enabled;
  if (!current || !sensor.enabled) for (const id of ["debug-temperature", "debug-register"]) setText(id, "");
  if (!current || !fan.enabled) for (const id of ["debug-duty", "debug-rpm"]) setText(id, "");
  if (!current) return setText("debug-stats", "");
  const rows = samples.map((row, i) => {
    const previous = samples[i - 1]?.edges;
    const pulses = previous != null && row.edges != null && row.edges >= previous ? row.edges - previous : null;
    return { ...row, pulses };
  });
  const { plot, rate } = graph(rows);
  if (sensor.enabled) sensorReadings(rows, plot);
  if (fan.enabled) motorReadings(rows, plot, rpm);
  setText(
    "debug-stats",
    `${rate} samples/s · target ${sampleMilliseconds} ms · ${rows.length} samples · ${skipped} skipped · ${ageMilliseconds} ms since upload`,
  );
  if ($("debug-details").open) $("debug-rows").replaceChildren(...rows.map(details).reverse());
}
