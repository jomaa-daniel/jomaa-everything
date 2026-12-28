import {
  HUB_TIMEOUT,
  HUB_UNREACHABLE,
  Status,
  selectedDevices,
  deviceStatus,
} from "/lights/controller.mjs";

const networkIssues = new Map([
  [HUB_TIMEOUT, "the hub took too long"],
  [HUB_UNREACHABLE, "can't reach the hub"],
]);
function explanation(error) {
  const status = /HTTP (\d+)/.exec(error)?.[1];
  if (status) {
    const code = Number(status);
    if (code === 429) return "too many requests, try again shortly";
    if (code === 401 || code === 403) return "access refused";
  }
  return networkIssues.get(error) ?? "not responding";
}
const span = (className, textContent = "") =>
  Object.assign(document.createElement("span"), { className, textContent });
const dot = (state) => span("dot " + state);
function problem({ name, status, error }) {
  const entry = document.createElement("li");
  entry.title = error;
  entry.append(
    dot(status),
    span("problem-name", name),
    span("problem-reason", explanation(error)),
  );
  return entry;
}

export function renderDevices(app, opened, descriptions) {
  const labels = [],
    dots = [],
    issues = [];
  for (const id of selectedDevices(app)) {
    const name = app.targets.get(id)?.name ?? id;
    const status = deviceStatus(app, id);
    const label = descriptions[status],
      error = app.failed[id];
    labels.push([name, label].join(" "));
    const indicator = dot(status);
    indicator.title = name + ": " + (error ?? label);
    dots.push(indicator);
    if (status === Status.offline) issues.push({ name, status, error });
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
