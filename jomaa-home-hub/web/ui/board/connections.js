import { $, ground, sensorSupply, vsys } from "./dom.js";
import { Signal } from "/debug/pico-pins.js";
import { rail, componentFor, components, picoParts, powerType, inputFor } from "/manage/circuit.js";
import { matchesBus, terminalFor } from "/debug/wiring-draft.js";
import { supplyVoltage, createsLoop, powerPath, reachesHeader, loadPath, hasCommonGround } from "./power.js";

const owner = (node) => node.closest(".part");
const gpio = (node) => (node.dataset.gpio === undefined ? null : Number(node.dataset.gpio));
const sourceKey = (node) => node.dataset.source ?? gpio(node);
const partner = new Map([
  [Signal.Sda, Signal.Scl],
  [Signal.Scl, Signal.Sda],
]);
const analogPins = new Set([26, 27, 28]);

export function connectionsFor(scene) {
  const lookupSource = (key) => (Number.isInteger(key) ? scene.pins.get(key) : scene.sources.get(key));
  const sourceType = (pin) =>
    pin.dataset.kind ?? scene.selection.catalog.header[Number(pin.dataset.source) - 1] ?? pin.dataset.source;
  const upstream = (port) => lookupSource(scene.diagram.power[port.dataset.port]);

  function signalPin(node) {
    const visited = new Set();
    while (node && !visited.has(node)) {
      visited.add(node);
      const splice = node.closest("[data-rail]");
      if (!splice) return gpio(node);
      const trunk = terminalFor(splice.dataset.trunk);
      if (trunk) return trunk.assigned(scene.selection.wiring);
      node = upstream(splice.querySelector("[data-port]"));
    }
    return null;
  }
  const gpioFor = (port) => signalPin(upstream(port));

  function matchesPort(port, pin) {
    const kind = powerType(port);
    const bus = partner.get(kind);
    const direct = gpio(pin) !== null;
    if (!direct) {
      if (!pin.dataset.source || sourceType(pin) !== kind || owner(port) === owner(pin)) return false;
      if (!bus) return true;
    }
    const number = signalPin(pin);
    if (number === null) return !direct;
    const { board, wiring, draft } = scene.selection;
    if ((direct && draft.at(number)) || !board.pins(wiring.sensor).available(number)) return false;
    if (kind === rail.analog) return analogPins.has(number);
    if (!bus) return kind === Signal.Pwm || kind === Signal.Tach;
    const other = inputFor(owner(port), bus);
    return matchesBus(kind, number, other ? gpioFor(other) : null);
  }

  function restore(saved) {
    if (!saved) return;
    const used = new Set();
    for (const port of scene.ports) {
      const key = saved[port.dataset.port];
      const pin = lookupSource(key);
      if (pin && !used.has(pin) && matchesPort(port, pin)) {
        scene.diagram.connect(port.dataset.port, sourceKey(pin));
        used.add(pin);
      }
    }
  }
  function powerTarget(port) {
    if (!port || port.closest("[hidden]")) return null;
    const source = upstream(port);
    return source && !source.closest("[hidden]") && matchesPort(port, source) ? source : null;
  }
  const connectedPort = (source) => scene.ports.find((port) => powerTarget(port) === source);
  function attachment(node) {
    const { draft, wiring } = scene.selection;
    const terminal = terminalFor(node.dataset.signal) ?? draft.at(gpio(node) ?? NaN);
    if (terminal) return terminal.assigned(wiring) === null ? null : () => terminal.disconnect(wiring);
    const port = node.dataset.port && powerTarget(node) ? node : connectedPort(node);
    if (!port) return null;
    return () => {
      scene.diagram.disconnect(port.dataset.port);
      scene.save();
    };
  }

  function pair(a, b) {
    if (!a || !b || a === b || attachment(a) || attachment(b)) return null;
    const [port, pin] = [a, b].sort((a, b) => priority(b) - priority(a));
    const terminal = terminalFor(port.dataset.signal);
    const { wiring, board } = scene.selection;
    if (terminal && gpio(pin) !== null) return terminal.connection(wiring, board, gpio(pin));
    if (!port.dataset.port || !matchesPort(port, pin)) return null;
    if (port.dataset.port === vsys && supplyVoltage(pin, powerTarget) && voltageWarning(pin)) return null;
    if (pin.dataset.source && createsLoop(owner(port), owner(pin), powerTarget)) return null;
    return () => {
      scene.diagram.connect(port.dataset.port, sourceKey(pin));
      scene.save();
    };
  }

  function voltageWarning(pin) {
    const voltage = supplyVoltage(pin, powerTarget);
    const { minVolts, maxVolts } = scene.selection.catalog.vsys;
    if (voltage && voltage >= minVolts && voltage <= maxVolts) return "";
    const reason = voltage ? `${voltage} V is outside the VSYS range.` : "Set the source voltage.";
    return `${reason} VSYS requires ${minVolts}–${maxVolts} V.`;
  }
  const supply = () => scene.ports.find((port) => port.dataset.port === vsys);
  function showSupplyWarning() {
    const source = powerTarget(supply());
    const message = source ? voltageWarning(source) : "";
    Object.assign($("vsys-warning"), { hidden: !message, textContent: message });
  }
  function boardPower() {
    const input = supply();
    const pin = powerTarget(input);
    return !pin || voltageWarning(pin)
      ? null
      : powerPath(
          input,
          scene.ports.filter((port) => port.dataset.source),
          powerTarget,
        );
  }
  function stripPower(board, path = loadPath($("strip-fields"), powerTarget)) {
    if (!path || !hasCommonGround(path, board, powerTarget)) return "Connect strip power and common ground";
    const expected = scene.selection.catalog.strip.supplyVolts;
    return supplyVoltage(powerTarget($("strip-power")), powerTarget) === expected
      ? ""
      : `Set the strip supply to ${expected} V`;
  }
  function powerFlow() {
    const board = boardPower();
    const active = new Set(board?.ports);
    for (const part of scene.parts) {
      if (part.hidden || part.dataset.rail || !part.matches(".part")) continue;
      const positive = inputFor(part, sensorSupply);
      if (positive) {
        const inputs = new Set();
        const trace = (port) => {
          inputs.add(port);
          return powerTarget(port);
        };
        if (reachesHeader(positive, trace) && reachesHeader(inputFor(part, ground), trace))
          for (const port of inputs) active.add(port);
        continue;
      }
      const path = loadPath(part, powerTarget);
      const spec = componentFor(part);
      if (spec === components.fan) {
        const spinning = !!path && (!scene.selection.virtual || scene.motorSpeeds.get(part) > 0);
        part.querySelector(".rotor").classList.toggle("spinning", spinning);
        if (!spinning) continue;
      }
      if (!path || (spec === picoParts.strip && stripPower(board, path))) continue;
      for (const port of path.ports) active.add(port);
    }
    return active;
  }
  return {
    attached: (node) => !!attachment(node),
    detach: (node) => attachment(node)?.(),
    pair,
    restore,
    connectedPort,
    voltageWarning,
    showSupplyWarning,
    powerType,
    sourceType,
    sourceKey,
    lookupSource,
    gpioFor,
    matchesPort,
    powerTarget,
    boardPower,
    stripPower,
    powerFlow,
  };
}

// A header ground can accept a supply return or serve as the source for a ground lead.
function priority({ dataset: { port, signal, source } }) {
  if (signal || (port && !source)) return 2;
  return port ? 1 : 0;
}
