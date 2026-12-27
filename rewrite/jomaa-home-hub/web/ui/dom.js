export const $ = (id) => document.getElementById(id);

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function notify(text, success = false) {
  const notice = $("notice");
  notice.className = text ? (success ? "success" : "error") : "";
  notice.textContent = text;
}
export function when(timestamp) {
  return new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
export function action(text, label, className, run) {
  const button = element("button", text, className);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", run);
  return button;
}
export function restoreFocus(id) {
  const control = id && $(id);
  if (control && !control.closest("[hidden]") && !control.disabled) control.focus({ preventScroll: true });
}
