export const $ = (id) => document.getElementById("prototype-" + id);
import { element } from "../dom.js";
export { element };
export const button = (text) => Object.assign(element("button", text), { type: "button" });
export function say(message = "", error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}
