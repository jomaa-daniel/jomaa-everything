import { $, element, say } from "./prototype-dom.js";

function download(filename, type, data) {
  const anchor = element("a");
  anchor.download = filename;
  const url = URL.createObjectURL(new Blob([data], { type }));
  try {
    anchor.href = url;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

function csv(values) {
  return values.map((value) => '"' + String(value ?? "").replaceAll('"', '""') + '"').join(",");
}
function lengths(model, geometry) {
  const { grid, wireLengths } = model.config;
  const basis = `Estimated at ${grid.pitchMillimeters} mm pitch · ${wireLengths.allowanceMillimeters} mm added per wire`;
  const headings = ["Signal", "From", "To", "Route (mm)", "Cut (mm)", "Basis", "Label", "Color", "Voltage (V)"];
  const records = model.drawing.wires.map((wire, index) => {
    const { signal, from, to, label = "", voltage } = wire;
    const measured = geometry.measurements(wire, index);
    const text = /^\s*[=+@-]/.test(label) ? "'" + label : label;
    return csv([
      model.nets[signal].label,
      geometry.name(from),
      geometry.name(to),
      measured?.route.toFixed(1),
      measured?.cut,
      measured ? basis : "Measure installed off-board lead",
      text,
      geometry.colorFor(wire),
      voltage,
    ]);
  });
  return [csv(headings), ...records].join("\r\n");
}

export function prototypeFiles(storage, model, geometry) {
  function bind(on, signal, replace) {
    const input = $("file");
    let pending;
    on($("import"), "click", () => input.click());
    on(input, "change", async () => {
      const [file] = input.files;
      input.value = "";
      if (!file) return;
      const { drawing } = model;
      const read = file.text();
      pending = read;
      const active = () => !signal.aborted && pending === read && model.drawing === drawing;
      try {
        const text = await read;
        if (active()) replace(() => model.replace(JSON.parse(text)), "Layout imported.");
      } catch (error) {
        if (active()) say(error.message, true);
      } finally {
        if (pending === read) pending = undefined;
      }
    });
    on($("export"), "click", () =>
      download("prototype-board.json", "application/json", JSON.stringify(model.drawing, null, 2)),
    );
    on($("wire-lengths"), "click", () =>
      download("prototype-wire-lengths.csv", "text/csv;charset=utf-8", lengths(model, geometry)),
    );
  }
  function load() {
    try {
      const json = localStorage.getItem(storage);
      if (json !== null) model.replace(JSON.parse(json));
    } catch {
      say("The saved layout could not be opened. The starter board is displayed.", true);
    }
  }
  function save() {
    try {
      localStorage.setItem(storage, JSON.stringify(model.drawing));
    } catch {
      say("Browser storage is unavailable. Export this layout to keep it.", true);
    }
  }
  return { load, save, bind };
}
