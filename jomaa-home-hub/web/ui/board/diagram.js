import { validPart } from "/manage/circuit.js";
import { wiringParts } from "/debug/pico-pins.js";
import { virtualGroups } from "./board.js";

export class Diagram {
  items = [];
  power = {};
  settings = {};
  positions = {};

  constructor(saved) {
    const { outputs, controls, grid } = saved ?? {};
    this.outputs = { pwm: outputs?.pwm ?? {}, screens: outputs?.screens ?? {} };
    this.controls = controls;
    this.grid = grid;
  }
  add(item) {
    if (!validPart(item) || this.items.some((existing) => existing.id === item.id)) return false;
    this.items.push(item);
    return true;
  }
  remove(id, inputs, outputs) {
    this.items = this.items.filter((part) => part.id !== id);
    for (const store of [this.settings, this.positions, this.grid, this.outputs.screens]) delete store?.[id];
    for (const [port, source] of Object.entries(this.power))
      if (inputs.has(port) || outputs.has(source)) this.disconnect(port);
  }
  connect(port, source) {
    for (const [input, output] of Object.entries(this.power)) if (output === source) this.disconnect(input);
    this.power[port] = source;
  }
  disconnect(port) {
    delete this.power[port];
  }
  resetButton() {
    delete this.controls?.buttonClicks;
  }
  resetSwitch() {
    delete this.controls?.encoderClicks;
  }
  clickButton() {
    const controls = (this.controls ??= {});
    controls.buttonClicks = controls.buttonClicks === 1 ? 2 : 1;
  }
  clickSwitch(limit) {
    const controls = (this.controls ??= {});
    const clicks = controls.encoderClicks ?? 0;
    if (clicks < limit) controls.encoderClicks = clicks + 1;
  }
  rotate(turn, limit) {
    const controls = (this.controls ??= {});
    if (!turn) this.resetSwitch();
    const steps = turn ? (controls.encoderSteps ?? 0) + turn : 0;
    controls.encoderSteps = Math.max(-limit, Math.min(limit, steps));
  }
  physicalPower(selection, ports) {
    const keep = { ...this.power };
    if (selection.hasBoardWiring) {
      const temporary = virtualGroups.filter((group) => selection.virtualPart(wiringParts[group]));
      for (const input of temporary.flatMap(ports)) delete keep[input];
    }
    return keep;
  }
  snapshot(selection, ports) {
    const saved = { ...this };
    if (selection.standalone || selection.virtualDrawing) saved.wiring = selection.wiring;
    else saved.power = this.physicalPower(selection, ports);
    return saved;
  }
}
