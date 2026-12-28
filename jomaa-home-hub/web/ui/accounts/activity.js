function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, String(value)));
  if (text !== undefined) node.textContent = text;
  return node;
}

function axisLabel(x, y, text, end = false) {
  const attributes = { x, y, class: "access-label" };
  if (end) attributes["text-anchor"] = "end";
  return svg("text", attributes, text);
}

const opens = (day) => day.date + ": " + day.count + " opens";
export function accessChart({ days }) {
  const plot = svg("svg", { viewBox: "0 0 640 230", role: "img", "aria-labelledby": "access-title access-desc" });
  const title = svg("title", { id: "access-title" }, "Daily link opens (UTC)");
  const description = svg("desc", { id: "access-desc" }, days.map(opens).join("; "));
  plot.append(title, description);
  const peak = days.reduce((largest, d) => Math.max(largest, d.count), 1);
  const height = (count) => 145 * (count / peak);
  for (const value of new Set([0, Math.ceil(peak / 2), peak])) {
    const y = 185 - height(value);
    plot.append(
      svg("line", { class: "access-axis", x1: 45, x2: 625, y1: y, y2: y }),
      axisLabel(35, y + 4, value, true),
    );
  }
  plot.append(axisLabel(45, 20, "Opens"));
  const step = 580 / Math.max(days.length, 1);
  for (const [position, day] of days.entries()) {
    const size = height(day.count);
    const bar = svg("rect", {
      class: "access-bar",
      x: 45 + (position + 0.1) * step,
      y: 185 - size,
      width: step * 0.8,
      height: size,
    });
    bar.append(svg("title", {}, opens(day)));
    plot.append(bar);
  }
  plot.append(axisLabel(45, 210, days[0]?.date ?? ""), axisLabel(625, 210, days.at(-1)?.date ?? "", true));
  return plot;
}

export function localDateTime(timestamp) {
  const local = new Date(timestamp);
  const offset = local.getTimezoneOffset() * 60000;
  return new Date(local.getTime() - offset).toISOString().slice(0, 16);
}
