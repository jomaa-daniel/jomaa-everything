import { wiringParts } from "/debug/pico-pins.js";
import { components } from "/manage/circuit.js";
import { ground, sensorSupply } from "./dom.js";

export function example({ defaults, header, simulation }, display) {
  const wiring = structuredClone(defaults);
  wiring.sensor.enabled = wiring.fan.enabled = true;
  const items = [];
  const terminals = new Map(Object.entries(components).map(([key, spec]) => [spec, key]));
  function add(spec, options) {
    const id = "part-" + crypto.randomUUID();
    items.push({ kind: terminals.get(spec), id, ...options });
    return id;
  }
  const grounds = header.flatMap((value, i) => (value === ground ? [String(i + 1)] : []));
  const vdd = String(header.indexOf(sensorSupply) + 1);
  const supply = add(components.supply);
  const volts = String(simulation.exampleFanVolts);
  const settings = { [supply]: { volts }, "fan-fields": { volts } };
  const power = {
    "fan-power": supply + "-out",
    "fan-ground": supply + "-return",
    [supply + "-common-ground"]: grounds[1],
    "sensor-ground": grounds[0],
    vdd,
  };
  if (display) {
    const screen = add(components.oled);
    const split = add(components.parallel, { rail: sensorSupply });
    power.vdd = split + "-out";
    power[split + "-input"] = vdd;
    power[screen + "-vcc"] = split + "-branch";
    power[screen + "-ground"] = grounds[2];
    for (const signal of wiringParts.sensor.signals)
      power[screen + "-" + signal] = add(components.parallel, { signal, rail: signal }) + "-branch";
  }
  return { wiring, items, power, settings };
}
