export const $ = (id) => document.getElementById(id);
export const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });
export const sensorSupply = "3V3";
export const ground = "GND";
export const vsys = "vsys";
export function setText(id, text) {
  const target = $(id);
  if (target.textContent !== text) target.textContent = text;
}
export function notice(message, error = false) {
  setText("notice", message);
  $("notice").className = error ? "error" : "";
}
export function rawText(sample) {
  return sample.error ?? (sample.raw === null ? "—" : "0x" + sample.raw.toString(16).toUpperCase().padStart(4, "0"));
}
export function showStrip(state, fault = "") {
  const color = !fault && state?.color;
  if (color) $("strip-fields").style.setProperty("--strip-color", color);
  else $("strip-fields").style.removeProperty("--strip-color");
  setText("strip-reading", fault || (state ? `${state.pixels} pixels · ${state.color}` : ""));
}
export const denied = (error) => [401, 403].includes(error.status);
