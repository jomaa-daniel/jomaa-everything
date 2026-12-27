export const $ = (id) => document.getElementById("prototype-" + id);
export const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });
export const button = (text) => Object.assign(element("button", text), { type: "button" });
export function say(message = "", error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}
