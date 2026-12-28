import { ground, sensorSupply, vsys, $ } from "./dom.js";
import { Signal } from "/debug/pico-pins.js";
import { matchesBus, terminalFor } from "/debug/wiring-draft.js";
import { supplyVoltage, createsLoop, powerPath, reachesHeader, loadPath, hasCommonGround } from "./power.js";

export function connectionsFor(scene, selection) {
  const canvas = scene.canvas;
  const connectedPort = (source) => scene.ports.find((port) => powerTarget(port) === source);
  function voltageWarning(pin) {
    const volts = supplyVoltage(pin, powerTarget);
    const { minVolts, maxVolts } = selection().catalog.vsys;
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
    const pin = powerTarget(canvas.querySelector('[data-port="vsys"]'));
    const warning = $("vsys-warning");
    warning.textContent = pin ? voltageWarning(pin) : "";
    warning.hidden = !warning.textContent;
  }
  function powerType(port) {
    if (port.dataset.port === vsys) return "external";
    if (port.dataset.source) return "return";
    if (port.dataset.kind) return port.dataset.kind;
    if (port.dataset.port === "fan-power") return "external";
    if (port.dataset.port === "fan-ground") return "return";
    return port.dataset.port === "vdd" ? sensorSupply : ground;
  }
  function sourceType(source) {
    return (
      source.dataset.kind ?? selection().catalog.header[Number(source.dataset.source) - 1] ?? source.dataset.source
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
      if (part.dataset.trunk) return selection().draft.assigned(terminalFor(part.dataset.trunk));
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
      !selection().board.pins(selection().wiring.sensor).available(gpio) ||
      (pin.dataset.gpio !== undefined && selection().draft.at(gpio))
    )
      return false;
    if (type === Signal.Pwm || type === Signal.Tach) return true;
    if (type === "analog") return [26, 27, 28].includes(gpio);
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
    if (signal) return selection().draft.assigned(terminalFor(signal)) !== null;
    if (gpio !== undefined) return Boolean(selection().draft.at(Number(gpio)) || connectedPort(button));
    if (port && powerTarget(button)) return true;
    return source !== undefined && Boolean(connectedPort(button));
  }
  function pair(a, b) {
    if (!a || !b || a === b || attached(a) || attached(b)) return null;
    // Header grounds accept a return lead and can also feed a ground terminal.
    const input = (button) => button.dataset.signal || (button.dataset.port && !button.dataset.source);
    const terminal = input(a) ? a : input(b) ? b : a.dataset.port ? a : b;
    const pin = terminal === a ? b : a;
    const { signal, port } = terminal.dataset;
    if (signal && pin.dataset.gpio !== undefined)
      return selection().draft.connect(terminalFor(signal), selection().board, Number(pin.dataset.gpio));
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
    const terminal = terminalFor(button.dataset.signal) ?? selection().draft.at(Number(button.dataset.gpio));
    if (terminal) selection().draft.disconnect(terminal);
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
    return volts === selection().catalog.strip.supplyVolts
      ? ""
      : `Set the strip supply to ${selection().catalog.strip.supplyVolts} V`;
  }
  function powerFlow() {
    const board = boardPower();
    const flowing = new Set(board?.ports);
    for (const part of scene.parts) {
      if (part.hidden || part.dataset.rail || part === $("pico-board")) continue;
      const input = part.querySelector('[data-port="vdd"],[data-port][data-kind="3V3"]');
      if (input) {
        const back = part.querySelector('[data-port="sensor-ground"],[data-port][data-kind="GND"]');
        const branch = new Set();
        const read = (port) => {
          branch.add(port);
          return powerTarget(port);
        };
        if (reachesHeader(input, read) && reachesHeader(back, read)) for (const port of branch) flowing.add(port);
        continue;
      }
      const path = loadPath(part, powerTarget);
      if (part.dataset.kind === "fan") {
        const rotor = part.querySelector(".rotor");
        const running = path && (!selection().virtual || scene.motorSpeeds.get(part) > 0);
        rotor.classList.toggle("spinning", Boolean(running));
        if (!running) continue;
      }
      if (part.dataset.kind === "strip" && stripPower(board, path)) continue;
      if (path) for (const port of path.ports) flowing.add(port);
    }
    return flowing;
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
