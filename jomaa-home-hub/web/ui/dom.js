export const $ = (id) => document.getElementById(id);

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function notify(textContent, success = false) {
  const className = success ? "success" : "error";
  Object.assign($("notice"), { textContent, className: textContent ? className : "" });
}
const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export const when = (timestamp) => localTime.format(new Date(timestamp));

export function action(text, label, className, run) {
  const button = labeled("button", label, { type: "button" });
  if (text !== undefined) button.textContent = text;
  if (className) button.className = className;
  button.addEventListener("click", run);
  return button;
}

export function bindLogin(signIn) {
  const form = $("login-form"),
    password = $("password"),
    username = $("username");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = event.submitter ?? form.querySelector("button");
    if (button.disabled) return;
    const name = username?.value.trim();
    const credentials = { password: password.value };
    if (name) credentials.username = name;
    password.value = "";
    button.disabled = true;
    try {
      await signIn(credentials);
    } finally {
      button.disabled = false;
    }
  };
}

export function mountPage(start, stop) {
  function activate() {
    window.addEventListener("pagehide", stop, { once: true });
    void start();
  }
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) activate();
  });
  activate();
}
export function restoreFocus(id) {
  const control = id && $(id);
  if (control && !control.closest("[inert],[hidden]") && !control.matches(":disabled"))
    control.focus({ preventScroll: true });
}

export function group(tag, className, ...children) {
  const node = element(tag, undefined, className);
  node.append(...children);
  return node;
}

export function labeled(tag, label, properties = {}) {
  const node = Object.assign(element(tag), properties);
  node.setAttribute("aria-label", label);
  return node;
}
