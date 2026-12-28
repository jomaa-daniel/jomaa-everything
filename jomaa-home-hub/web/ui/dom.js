export const $ = (id) => document.getElementById(id);

export function element(tag, text, className) {
  const properties = {};
  if (text !== undefined) properties.textContent = text;
  if (className) properties.className = className;
  return Object.assign(document.createElement(tag), properties);
}

export function notify(text, success = false) {
  const notice = $("notice");
  notice.className = text ? (success ? "success" : "error") : "";
  notice.textContent = text;
}
const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export const when = (timestamp) => localTime.format(new Date(timestamp));
export function action(text, label, className, run) {
  const button = element("button", text, className);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", run);
  return button;
}
export function restoreFocus(id) {
  if (!id) return;
  const target = $(id);
  if (!target || target.matches(":disabled") || target.closest("[inert],[hidden]")) return;
  target.focus({ preventScroll: true });
}
