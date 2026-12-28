import { $, element, rawText, setText } from "./dom.js";
import { clickCount } from "/manage/pin-monitor.js";
import { wiringParts } from "/debug/pico-pins.js";
function plot(id, rows, read, low, high, style, bars = false) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const start = rows[0].elapsed;
  const span = rows.at(-1).elapsed - start || 1;
  const range = high - low;
  let d = "",
    previous;
  for (const row of rows) {
    if (read(row) === null) {
      previous = null;
      continue;
    }
    const x = 4 + (412 * (row.elapsed - start)) / span;
    const y = range ? 88 - (80 * (read(row) - low)) / range : 48;
    if (bars) d += `M${x},88 V${y}`;
    else d += `${previous?.sequence === row.sequence - 1 ? "L" : "M"}${x},${y} h0`;
    previous = row;
  }
  path.setAttribute("d", d);
  path.setAttribute("class", style);
  $(id).append(path);
}
export function showSamples(data, selection) {
  const { samples, skipped, ageMilliseconds, leaseMilliseconds, sampleMilliseconds } = data;
  const last = samples.at(-1);
  const confirmedWiring = selection.applied;
  const { sensor, fan, encoder } = confirmedWiring;

  const board = selection.reportedBoard;
  $("sensor-stream").hidden = !board.supports(wiringParts.sensor);
  $("fan-stream").hidden = !board.supports(wiringParts.fan);
  $("encoder-stream").hidden = !board.supports(wiringParts.encoder);
  const stale = last && ageMilliseconds >= leaseMilliseconds;
  setText(
    "debug-state",
    !last
      ? "Waiting for the Pico. Debug support requires a USB image with live readings."
      : stale
        ? "Stream interrupted. Showing the last received samples."
        : "Receiving samples from the Pico",
  );
  $("debug-state").className = stale ? "warning" : "";
  for (const id of ["sensor-plot", "fan-plot", "debug-rows"]) $(id).replaceChildren();
  const pin = (gpio) => (gpio === null ? "unconnected" : `GP${gpio}`);
  setText(
    "debug-sensor-pins",
    sensor.enabled
      ? `I²C${sensor.bus} / 0x${sensor.address.toString(16)} / SDA ${pin(sensor.sda)} / SCL ${pin(sensor.scl)}`
      : "Not configured",
  );
  setText("debug-fan-pins", fan.enabled ? `PWM ${pin(fan.pwm)} / tach ${pin(fan.tach)}` : "Not configured");
  const switchPin = encoder.sw === undefined ? "" : ` / SW ${pin(encoder.sw)}`;
  setText(
    "debug-encoder-pins",
    encoder.enabled ? `CLK ${pin(encoder.clk)} / DT ${pin(encoder.dt)}${switchPin}` : "Not configured",
  );
  setText("debug-encoder-position", encoder.enabled ? `Position ${last?.encoder?.position ?? "—"}` : "");
  const reading = last?.encoder;
  const sw = reading?.sw === undefined ? "" : ` / SW ${reading.sw} · ${clickCount(reading.clicks)}`;
  setText("debug-encoder-levels", reading ? `CLK ${reading.clk} / DT ${reading.dt}${sw}` : "");
  for (const id of ["debug-temperature", "debug-register", "debug-duty", "debug-rpm", "debug-stats"]) setText(id, "");
  $("fan-key").hidden = !fan.enabled || last?.edges == null;
  if (!last) return;
  const rows = samples.map((item, i) => ({
    ...item,
    pulses:
      i && item.edges !== null && samples[i - 1].edges !== null && item.edges >= samples[i - 1].edges
        ? item.edges - samples[i - 1].edges
        : null,
  }));
  if (sensor.enabled) {
    setText(
      "debug-temperature",
      last.error ?? (last.celsius === null ? "Waiting for a reading" : last.celsius.toFixed(2) + " °C"),
    );
    const temperatures = rows.map((r) => r.celsius).filter((t) => t !== null);
    const low = Math.min(...temperatures),
      high = Math.max(...temperatures);
    setText(
      "debug-register",
      "Ambient register · " +
        rawText(last) +
        (temperatures.length ? ` · ${low.toFixed(2)} to ${high.toFixed(2)} °C` : ""),
    );
    if (temperatures.length) plot("sensor-plot", rows, (item) => item.celsius, low, high, "temperature");
  }
  if (fan.enabled) {
    setText("debug-duty", last.percent === null ? "Waiting for PWM" : `${last.percent}% duty · ${last.hz} Hz`);
    const peak = Math.max(1, ...rows.map((r) => r.pulses ?? 0));
    setText(
      "debug-rpm",
      last.edges === null
        ? "Tach not connected"
        : `${data.rpm ?? "—"} RPM · ${last.edges} edges since boot · ${last.level ? "high" : "low"}`,
    );
    plot("fan-plot", rows, (item) => item.pulses, 0, peak, "edges", true);
    plot("fan-plot", rows, (item) => item.percent, 0, 100, "duty");
  }
  const elapsed = last.elapsed - samples[0].elapsed;
  const rate = elapsed ? (((samples.length - 1) * 1000) / elapsed).toFixed(1) : "—";
  setText(
    "debug-stats",
    `${rate} samples/s · target ${sampleMilliseconds} ms · ${samples.length} samples · ${skipped} skipped · ${ageMilliseconds} ms since upload`,
  );
  if ($("debug-details").open)
    $("debug-rows").replaceChildren(
      ...rows.reverse().map((row) => {
        const tr = element("tr", "");
        for (const value of [
          row.sequence,
          row.elapsed,
          rawText(row),
          row.celsius,
          row.percent === null ? null : row.percent + "%",
          row.hz,
          row.pulses,
          row.level,
          row.encoder?.position,
          row.encoder ? `${row.encoder.clk} / ${row.encoder.dt}` : null,
          row.encoder?.sw,
          row.encoder?.clicks,
        ])
          tr.append(element("td", value ?? "—"));
        return tr;
      }),
    );
}
