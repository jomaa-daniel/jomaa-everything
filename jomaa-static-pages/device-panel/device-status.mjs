import { Status, selectedDevices, deviceStatus } from "/lights/controller.mjs";
function node(tag, className, textContent = "") {
  return Object.assign(document.createElement(tag), { className, textContent });
}

export function renderDevices(state, expanded, styles) {
  const labels = [],
    issues = [];
  const dots = selectedDevices(state).map((id) => {
    const name = state.targets.get(id)?.name ?? id;
    const status = deviceStatus(state, id);
    const { className, label } = styles.get(status);
    const error = state.failed[id];
    const dot = node("span", "dot " + className);
    dot.title = name + ": " + (error ?? label);
    labels.push(name + " " + label);
    if (status === Status.offline) {
      const row = document.createElement("li");
      row.title = error;
      row.append(
        node("span", dot.className),
        node("span", "problem-name", name),
        node("span", "problem-reason", state.problem(id)),
      );
      issues.push({ name, row });
    }
    return dot;
  });
  const display = document.getElementById("device-dots"),
    button = document.getElementById("status-toggle");
  display.replaceChildren(...dots);
  display.setAttribute("aria-label", labels.join(", "));
  button.disabled = display.hidden = !dots.length;
  const open = expanded && dots.length > 0;
  button.setAttribute("aria-expanded", String(open));
  document.getElementById("controller").classList.toggle("status-open", open);
  const list = document.getElementById("device-problems");
  list.hidden = !open;
  const rows = issues
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((issue) => issue.row);
  if (!rows.length)
    rows.push(
      node(
        "li",
        "problem-none",
        dots.length === 1
          ? "The device is answering."
          : `All ${dots.length} devices are answering.`,
      ),
    );
  list.replaceChildren(...rows);
}
