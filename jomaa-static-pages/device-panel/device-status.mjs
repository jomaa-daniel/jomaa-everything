import { Status, selectedDevices, deviceStatus } from "/lights/controller.mjs";

const span = (className, textContent = "") =>
  Object.assign(document.createElement("span"), { className, textContent });
const dot = (state) => span("dot " + state.className);
function problem({ name, status, error, reason }) {
  const entry = document.createElement("li");
  entry.title = error;
  entry.append(
    dot(status),
    span("problem-name", name),
    span("problem-reason", reason),
  );
  return entry;
}

export function renderDevices(app, opened, presentation) {
  const labels = [],
    dots = [],
    issues = [];
  for (const id of selectedDevices(app)) {
    const name = app.targets.get(id)?.name ?? id;
    const state = deviceStatus(app, id);
    const status = presentation.get(state);
    const { label } = status,
      error = app.failed[id];
    labels.push([name, label].join(" "));
    const indicator = dot(status);
    indicator.title = name + ": " + (error ?? label);
    dots.push(indicator);
    if (state === Status.offline)
      issues.push({ name, status, error, reason: app.problem(id) });
  }
  const display = document.getElementById("device-dots");
  display.replaceChildren(...dots);
  display.setAttribute("aria-label", labels.join(", "));
  const button = document.getElementById("status-toggle");
  button.disabled = display.hidden = !dots.length;
  const visible = opened && !button.disabled;
  button.setAttribute("aria-expanded", String(visible));
  document
    .getElementById("controller")
    .classList.toggle("status-open", visible);
  const list = document.getElementById("device-problems");
  list.hidden = !visible;
  if (issues.length) {
    const rows = issues
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(problem);
    list.replaceChildren(...rows);
  } else {
    const ok = document.createElement("li");
    ok.className = "problem-none";
    ok.textContent =
      dots.length === 1
        ? "The device is answering."
        : "All " + dots.length + " devices are answering.";
    list.replaceChildren(ok);
  }
}
