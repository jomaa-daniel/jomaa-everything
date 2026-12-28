import { wiringParts } from "/debug/pico-pins.js";
import { components } from "/manage/circuit.js";
import { ground, sensorSupply } from "./dom.js";

export function example(catalog, display) {
  const wiring = structuredClone(catalog.defaults);
  wiring.sensor.enabled = true;
  wiring.fan.enabled = true;
  const items = [];
  const add = (component, extra) => {
    const kind = Object.keys(components).find((key) => components[key] === component);
    const item = { kind, id: "part-" + crypto.randomUUID(), ...extra };
    items.push(item);
    return item.id;
  };
  const grounds = [];
  const rails = [];
  for (const [i, value] of catalog.header.entries()) {
    if (value === ground) grounds.push(String(i + 1));
    if (value === sensorSupply) rails.push(String(i + 1));
  }
  const supply = add(components.supply);
  const settings = { volts: String(catalog.simulation.exampleFanVolts) };
  const power = {
    vdd: rails[0],
    "sensor-ground": grounds[0],
    [supply + "-common-ground"]: grounds[1],
    "fan-power": supply + "-out",
    "fan-ground": supply + "-return",
  };
  if (display) {
    const screen = add(components.oled);
    const feed = add(components.parallel, { rail: sensorSupply });
    power[feed + "-input"] = rails[0];
    power.vdd = feed + "-out";
    power[screen + "-vcc"] = feed + "-branch";
    power[screen + "-ground"] = grounds[2];
    for (const signal of wiringParts.sensor.signals) {
      const split = add(components.parallel, { rail: signal, signal });
      power[screen + "-" + signal] = split + "-branch";
    }
  }
  return { wiring, items, settings: { [supply]: settings, "fan-fields": { ...settings } }, power };
}
