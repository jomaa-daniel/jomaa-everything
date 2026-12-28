import { ground, sensorSupply, vsys, $ } from "./dom.js";
import { Signal } from "/debug/pico-pins.js";
import { rail, componentFor, components, picoParts } from "/manage/circuit.js";
import { matchesBus, terminalFor } from "/debug/wiring-draft.js";
import { supplyVoltage, createsLoop, powerPath, reachesHeader, loadPath, hasCommonGround } from "./power.js";

export function connectionsFor(scene) {
  const canvas = scene.canvas;
  const connectedPort = (source) => scene.ports.find((port) => powerTarget(port) === source);
  function voltageWarning(pin) {
    const volts = supplyVoltage(pin, powerTarget);
    const { minVolts, maxVolts } = scene.selection.catalog.vsys;
    if (volts && volts >= minVolts && volts <= maxVolts) return "";
    return (
      (volts ? volts + " V is outside the VSYS range." : "Set the source voltage.") +
      " VSYS requires " +
      minVolts +
      "–" +
      maxVolts +
      " V."
    );
  }
  function showSupplyWarning() {
    const terminal = canvas.querySelector('[data-port="vsys"]');
    const source = powerTarget(terminal);
    const message = source ? voltageWarning(source) : "";
    const warning = $("vsys-warning");
    warning.hidden = !message;
    warning.textContent = message;
  }
  const fixedPorts = new Map([
    [vsys, rail.external],
    ["fan-power", rail.external],
    ["fan-ground", rail.negative],
    ["vdd", sensorSupply],
  ]);
  function powerType({ dataset }) {
    return dataset.source ? rail.negative : (dataset.kind ?? fixedPorts.get(dataset.port) ?? ground);
  }
  function sourceType(source) {
    return (
      source.dataset.kind ?? scene.selection.catalog.header[Number(source.dataset.source) - 1] ?? source.dataset.source
    );
  }
  function sourceKey(pin) {
    return pin.dataset.source ?? Number(pin.dataset.gpio);
  }
  function lookupSource(key) {
    return typeof key === "number" ? scene.pins.get(key) : scene.sources.get(key);
  }
  function gpioSource(pin) {
    const seen = new Set();
    while (pin?.closest("[data-rail]")) {
      const part = pin.closest("[data-rail]");
      if (seen.has(part)) return null;
      seen.add(part);
      if (part.dataset.trunk) return terminalFor(part.dataset.trunk).assigned(scene.selection.wiring);
      pin = lookupSource(scene.diagram.power[part.querySelector("[data-port]").dataset.port]);
    }
    return pin?.dataset.gpio === undefined ? null : Number(pin.dataset.gpio);
  }
  function gpioFor(port) {
    return gpioSource(lookupSource(scene.diagram.power[port.dataset.port]));
  }
  function matchesPort(port, pin) {
    const type = powerType(port);
    if (pin.dataset.gpio === undefined) {
      if (
        pin.dataset.source === undefined ||
        type !== sourceType(pin) ||
        port.closest(".part") === pin.closest(".part")
      )
        return false;
      if (type !== Signal.Sda && type !== Signal.Scl) return true;
    }
    const gpio = gpioSource(pin);
    if (gpio === null) return Boolean(pin.dataset.source);
    if (
      !scene.selection.board.pins(scene.selection.wiring.sensor).available(gpio) ||
      (pin.dataset.gpio !== undefined && scene.selection.draft.at(gpio))
    )
      return false;
    if (type === Signal.Pwm || type === Signal.Tach) return true;
    if (type === rail.analog) return [26, 27, 28].includes(gpio);
    if (type !== Signal.Sda && type !== Signal.Scl) return false;
    const other = port.closest(".part").querySelector(type === Signal.Sda ? '[data-kind="scl"]' : '[data-kind="sda"]');
    const partner = other ? gpioFor(other) : null;
    return matchesBus(type, gpio, partner);
  }
  function powerTarget(port) {
    if (port.closest("[hidden]")) return null;
    const source = lookupSource(scene.diagram.power[port.dataset.port]);
    return source && !source.closest("[hidden]") && matchesPort(port, source) ? source : null;
  }
  function attached(button) {
    const { gpio, signal, port, source } = button.dataset;
    if (signal) return terminalFor(signal).assigned(scene.selection.wiring) !== null;
    if (gpio !== undefined) return Boolean(scene.selection.draft.at(Number(gpio)) || connectedPort(button));
    if (port && powerTarget(button)) return true;
    return source !== undefined && Boolean(connectedPort(button));
  }
  function pair(a, b) {
    if (!a || !b || a === b || attached(a) || attached(b)) return null;
    // Header grounds accept a return lead and can also feed a ground terminal.
    const input = ({ dataset }) => dataset.signal || (dataset.port && !dataset.source);
    const terminal = input(a) ? a : input(b) ? b : a.dataset.port ? a : b;
    const pin = terminal === a ? b : a;
    const { signal, port } = terminal.dataset;
    if (signal && pin.dataset.gpio !== undefined)
      return terminalFor(signal).connection(scene.selection.wiring, scene.selection.board, Number(pin.dataset.gpio));
    if (port && matchesPort(terminal, pin)) {
      if (port === vsys && supplyVoltage(pin, powerTarget) && voltageWarning(pin)) return null;
      if (pin.dataset.source !== undefined && createsLoop(terminal.closest(".part"), pin.closest(".part"), powerTarget))
        return null;
      return () => {
        scene.diagram.connect(port, sourceKey(pin));
        scene.save();
      };
    }
    return null;
  }
  function detach(button) {
    const terminal = terminalFor(button.dataset.signal) ?? scene.selection.draft.at(Number(button.dataset.gpio));
    if (terminal) terminal.disconnect(scene.selection.wiring);
    else {
      const port = button.dataset.port && powerTarget(button) ? button : connectedPort(button);
      scene.diagram.disconnect(port.dataset.port);
      scene.save();
    }
  }
  function boardPower() {
    const input = canvas.querySelector('[data-port="vsys"]');
    const source = powerTarget(input);
    if (!source || voltageWarning(source)) return null;
    return powerPath(
      input,
      scene.ports.filter((port) => port.dataset.source),
      powerTarget,
    );
  }

  function stripPower(board, path = loadPath($("strip-fields"), powerTarget)) {
    if (!path || !hasCommonGround(path, board, powerTarget)) return "Connect strip power and common ground";
    const volts = supplyVoltage(powerTarget($("strip-power")), powerTarget);
    return volts === scene.selection.catalog.strip.supplyVolts
      ? ""
      : `Set the strip supply to ${scene.selection.catalog.strip.supplyVolts} V`;
  }
  function headerCircuit(positive, negative) {
    const path = new Set();
    const trace = (port) => {
      path.add(port);
      return powerTarget(port);
    };
    return reachesHeader(positive, trace) && reachesHeader(negative, trace) ? path : null;
  }

  function poweredPorts(part, board) {
    const high = part.querySelector('[data-port="vdd"],[data-port][data-kind="3V3"]');
    if (high) {
      const ground = part.querySelector('[data-port="sensor-ground"],[data-port][data-kind="GND"]');
      return headerCircuit(high, ground);
    }
    const component = componentFor(part);
    const path = loadPath(part, powerTarget);
    if (component === components.fan) {
      const spinning = !!path && (!scene.selection.virtual || scene.motorSpeeds.get(part) > 0);
      part.querySelector(".rotor").classList.toggle("spinning", spinning);
      if (!spinning) return null;
    }
    if (component === picoParts.strip && stripPower(board, path)) return null;
    return path?.ports;
  }

  function powerFlow() {
    const board = boardPower();
    const visible = new Set(board?.ports);
    for (const part of scene.parts) {
      if (!part.matches(".part:not([hidden]):not([data-rail])")) continue;
      const circuit = poweredPorts(part, board);
      if (circuit) for (const terminal of circuit) visible.add(terminal);
    }
    return visible;
  }

  return {
    attached,
    pair,
    detach,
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
