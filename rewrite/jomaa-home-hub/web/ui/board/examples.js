import { wiringParts } from "/debug/pico-pins.js";
import { ground, sensorSupply } from "./dom.js";
export function example(catalog, display) {
  const initial = structuredClone(catalog.defaults);
  initial.sensor.enabled = initial.fan.enabled = true;
  const headers = (label) => catalog.header.flatMap((name, i) => (name === label ? [String(i + 1)] : []));
  const [sensorGround, common, oledGround] = headers(ground);
  const id = "part-" + crypto.randomUUID();
  const volts = String(catalog.simulation.exampleFanVolts);
  const drawing = {
    wiring: initial,
    items: [{ kind: "supply", id }],
    settings: { [id]: { volts }, "fan-fields": { volts } },
    power: {
      vdd: headers(sensorSupply)[0],
      "sensor-ground": sensorGround,
      [id + "-common-ground"]: common,
      "fan-power": id + "-out",
      "fan-ground": id + "-return",
    },
  };
  if (display) {
    const add = (kind, settings = {}) => {
      const id = "part-" + crypto.randomUUID();
      drawing.items.push({ kind, id, ...settings });
      return id;
    };
    const oled = add("oled");
    const rail = add("parallel", { rail: sensorSupply });
    drawing.power[rail + "-input"] = drawing.power.vdd;
    drawing.power.vdd = rail + "-out";
    drawing.power[oled + "-vcc"] = rail + "-branch";
    drawing.power[oled + "-ground"] = oledGround;
    for (const signal of wiringParts.sensor.signals) {
      const junction = add("parallel", { rail: signal, signal });
      drawing.power[oled + "-" + signal] = junction + "-branch";
    }
  }
  return drawing;
}
