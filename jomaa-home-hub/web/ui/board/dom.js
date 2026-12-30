import { $ } from "../dom.js";
export { $, element } from "../dom.js";
export const sensorSupply = "3V3";
export const ground = "GND";
export const vsysPin = "VSYS";
export const vsys = vsysPin.toLowerCase();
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
  const color = state?.color;
  $("strip-fields").style.setProperty("--strip-color", fault || !color ? "" : color);
  setText("strip-reading", fault || (state ? `${state.pixels} pixels · ${color}` : ""));
}
export { accessDenied as denied } from "../../json-client.js";
