import { $ } from "../dom.js";
export { $, element } from "../dom.js";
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
export function rawText({ error, raw }) {
  if (error != null) return error;
  if (raw === null) return "—";
  return "0x" + raw.toString(16).padStart(4, "0").toUpperCase();
}
export function showStrip(state, fault = "") {
  const style = $("strip-fields").style;
  if (fault || !state?.color) style.removeProperty("--strip-color");
  else style.setProperty("--strip-color", state.color);
  const info = state ? [state.pixels + " pixels", state.color].join(" · ") : "";
  setText("strip-reading", fault || info);
}
export const denied = (error) => [401, 403].includes(error.status);
