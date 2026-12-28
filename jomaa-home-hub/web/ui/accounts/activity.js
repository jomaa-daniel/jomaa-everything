const svgNamespace = "http://www.w3.org/2000/svg";

function svgElement(tag, attributes, text) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

export function accessChart(activity) {
  const svg = svgElement("svg", { viewBox: "0 0 640 230", role: "img", "aria-labelledby": "access-title access-desc" });
  svg.append(
    svgElement("title", { id: "access-title" }, "Daily link opens (UTC)"),
    svgElement("desc", { id: "access-desc" }, activity.days.map((day) => `${day.date}: ${day.count} opens`).join("; ")),
  );
  const maximum = Math.max(1, ...activity.days.map((day) => day.count));
  for (const count of new Set([0, Math.ceil(maximum / 2), maximum])) {
    const y = 185 - (count / maximum) * 145;
    svg.append(
      svgElement("line", { x1: 45, x2: 625, y1: y, y2: y, class: "access-axis" }),
      svgElement("text", { x: 35, y: y + 4, "text-anchor": "end", class: "access-label" }, count),
    );
  }
  svg.append(svgElement("text", { x: 45, y: 20, class: "access-label" }, "Opens"));
  const width = 580 / Math.max(1, activity.days.length);
  activity.days.forEach((day, index) => {
    const height = (day.count / maximum) * 145;
    const bar = svgElement("rect", {
      x: 45 + index * width + width * 0.1,
      y: 185 - height,
      width: width * 0.8,
      height,
      class: "access-bar",
    });
    bar.append(svgElement("title", {}, `${day.date}: ${day.count} opens`));
    svg.append(bar);
  });
  const first = activity.days[0]?.date ?? "";
  const last = activity.days.at(-1)?.date ?? "";
  svg.append(
    svgElement("text", { x: 45, y: 210, class: "access-label" }, first),
    svgElement("text", { x: 625, y: 210, "text-anchor": "end", class: "access-label" }, last),
  );
  return svg;
}

export function localDateTime(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
