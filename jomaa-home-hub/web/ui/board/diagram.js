import { readPart } from "./storage.js";
import { components } from "/manage/circuit.js";
import { wiringParts } from "/debug/pico-pins.js";

import { virtualGroups } from "./board.js";

export class Diagram {
  power = {};
  positions = {};
  settings = {};
  items = [];
  constructor(saved) {
    this.outputs = { pwm: saved?.outputs?.pwm ?? {}, screens: saved?.outputs?.screens ?? {} };
    this.controls = saved?.controls;
    this.grid = saved?.grid;
  }
  add(item) {
    if (!readPart(item, components) || this.items.some((other) => other.id === item.id)) return false;
    this.items.push(item);
    return true;
  }
  remove(id, inputs, outputs) {
    for (const [port, source] of Object.entries(this.power))
      if (inputs.has(port) || outputs.has(source)) delete this.power[port];
    delete this.positions[id];
    delete this.grid?.[id];
    delete this.settings[id];
    delete this.outputs.screens[id];
    this.items = this.items.filter((item) => item.id !== id);
  }
  connect(port, source) {
    for (const key of Object.keys(this.power)) if (this.power[key] === source) delete this.power[key];
    this.power[port] = source;
  }
  disconnect(port) {
    delete this.power[port];
  }
  resetButton() {
    delete this.controls?.buttonClicks;
  }
  clickButton() {
    this.controls = { ...this.controls, buttonClicks: ((this.controls?.buttonClicks ?? 0) % 2) + 1 };
  }
  resetSwitch() {
    delete this.controls?.encoderClicks;
  }
  clickSwitch(limit) {
    const count = this.controls?.encoderClicks ?? 0;
    if (count < limit) this.controls = { ...this.controls, encoderClicks: count + 1 };
  }
  rotate(turn, limit) {
    if (!turn) this.resetSwitch();
    const next = (this.controls?.encoderSteps ?? 0) + turn;
    this.controls = { ...this.controls, encoderSteps: turn ? Math.max(-limit, Math.min(limit, next)) : 0 };
  }
  physicalPower(selection, ports) {
    const power = { ...this.power };
    if (!selection.hasBoardWiring) return power;
    for (const group of virtualGroups)
      if (selection.virtualPart(wiringParts[group])) for (const port of ports(group)) delete power[port];
    return power;
  }
  snapshot(selection, ports) {
    if (selection.standalone || selection.virtualDrawing) return { ...this, wiring: selection.wiring };
    return { ...this, power: this.physicalPower(selection, ports) };
  }
}
