import {
  HUB_TIMEOUT,
  HUB_UNREACHABLE,
  selectedDevices,
  deviceStatus,
} from "/lights/controller.mjs";
const $ = (id) => document.getElementById(id);
function reasonText(reason) {
  if (/HTTP (401|403)/.test(reason)) return "access refused";
  if (/HTTP 429/.test(reason)) return "too many requests, try again shortly";
  if (reason === HUB_TIMEOUT) return "the hub took too long";
  if (reason === HUB_UNREACHABLE) return "can't reach the hub";
  return "not responding";
}

export function renderDevices(app, opened, descriptions) {
  const nameOf = (id) => app.targets.get(id)?.name ?? id;
  const ids = selectedDevices(app);
  const dots = $("device-dots");
  dots.replaceChildren(
    ...ids.map((id) => {
      const status = deviceStatus(app, id);
      const dot = document.createElement("span");
      dot.className = `dot ${status}`;
      dot.title = `${nameOf(id)}: ${app.failed[id] ?? descriptions[status]}`;
      return dot;
    }),
  );
  dots.setAttribute(
    "aria-label",
    ids
      .map((id) => `${nameOf(id)} ${descriptions[deviceStatus(app, id)]}`)
      .join(", "),
  );
  dots.hidden = !ids.length;

  const toggle = $("status-toggle");
  const open = opened && ids.length > 0;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.disabled = !ids.length;
  $("controller").classList.toggle("status-open", open);
  const offline = ids.filter((id) => deviceStatus(app, id) === "offline");
  const problems = $("device-problems");
  problems.replaceChildren(
    ...(offline.length
      ? offline
          .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
          .map((id) => {
            const item = document.createElement("li");
            item.title = app.failed[id];
            const dot = document.createElement("span");
            dot.className = "dot offline";
            const name = document.createElement("span");
            name.className = "problem-name";
            name.textContent = nameOf(id);
            const reason = document.createElement("span");
            reason.className = "problem-reason";
            reason.textContent = reasonText(app.failed[id]);
            item.append(dot, name, reason);
            return item;
          })
      : [
          Object.assign(document.createElement("li"), {
            className: "problem-none",
            textContent:
              ids.length === 1
                ? "The device is answering."
                : `All ${ids.length} devices are answering.`,
          }),
        ]),
  );
  problems.hidden = !open;
}
