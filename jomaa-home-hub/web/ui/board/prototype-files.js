import { $, element, say } from "./prototype-dom.js";
function download(filename, type, data) {
  const link = Object.assign(element("a"), {
    download: filename,
    href: URL.createObjectURL(new Blob([data], { type })),
  });
  try {
    link.click();
  } finally {
    URL.revokeObjectURL(link.href);
  }
}

function lengths(model, geometry) {
  const rows = [["Signal", "From", "To", "Route (mm)", "Cut (mm)", "Basis", "Label", "Color", "Voltage (V)"]];
  const {
    grid: { pitchMillimeters },
    wireLengths: { allowanceMillimeters },
  } = model.config;
  for (const [index, wire] of model.drawing.wires.entries()) {
    const label = wire.label ?? "";
    const measured = geometry.measurements(wire, index);
    rows.push([
      model.nets[wire.signal].label,
      geometry.name(wire.from),
      geometry.name(wire.to),
      measured?.route.toFixed(1) ?? "",
      measured?.cut ?? "",
      measured
        ? `Estimated at ${pitchMillimeters} mm pitch · ${allowanceMillimeters} mm added per wire`
        : "Measure installed off-board lead",
      /^[\s]*[=+@-]/.test(label) ? "'" + label : label,
      geometry.colorFor(wire),
      wire.voltage ?? "",
    ]);
  }
  const quote = (value) => '"' + String(value).replaceAll('"', '""') + '"';
  return rows.map((row) => row.map(quote).join(",")).join("\r\n");
}
export function prototypeFiles(storage, model, geometry) {
  return {
    load() {
      try {
        const saved = localStorage.getItem(storage);
        if (saved !== null) model.replace(JSON.parse(saved));
      } catch {
        say("The saved layout could not be opened. The starter board is displayed.", true);
      }
    },
    save() {
      try {
        localStorage.setItem(storage, JSON.stringify(model.drawing));
      } catch {
        say("Browser storage is unavailable. Export this layout to keep it.", true);
      }
    },
    bind(on, signal, replace) {
      let pending;
      on($("import"), "click", () => $("file").click());
      on($("file"), "change", async () => {
        const file = $("file").files[0];
        $("file").value = "";
        if (!file) return;
        pending = file;
        const before = model.drawing;
        const current = () => !signal.aborted && pending === file && before === model.drawing;
        try {
          const next = JSON.parse(await file.text());
          if (!current()) return;
          replace(() => model.replace(next), "Layout imported.");
        } catch (error) {
          if (current()) say(error.message, true);
        } finally {
          if (pending === file) pending = undefined;
        }
      });
      on($("export"), "click", () =>
        download("prototype-board.json", "application/json", JSON.stringify(model.drawing, null, 2)),
      );
      on($("wire-lengths"), "click", () =>
        download("prototype-wire-lengths.csv", "text/csv;charset=utf-8", lengths(model, geometry)),
      );
    },
  };
}
