function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, String(value)));
  if (text !== undefined) node.textContent = text;
  return node;
}

function axisLabel(x, y, text, end = false) {
  return svg("text", { x, y, class: "access-label", ...(end && { "text-anchor": "end" }) }, text);
}

export function accessChart({ days }) {
  const plot = svg("svg", { viewBox: "0 0 640 230", role: "img", "aria-labelledby": "access-title access-desc" });
  const maximum = Math.max(1, ...days.map((day) => day.count));
  const height = (value) => (145 * value) / maximum;
  const width = 580 / Math.max(1, days.length);
  const captions = days.map(({ date, count }) => date + ": " + count + " opens");
  plot.append(
    svg("title", { id: "access-title" }, "Daily link opens (UTC)"),
    svg("desc", { id: "access-desc" }, captions.join("; ")),
  );
  for (const value of new Set([0, Math.ceil(maximum / 2), maximum])) {
    const y = 185 - height(value);
    plot.append(
      svg("line", { class: "access-axis", x1: 45, x2: 625, y1: y, y2: y }),
      axisLabel(35, y + 4, value, true),
    );
  }
  const bars = days.map(({ count }, i) => {
    const size = height(count);
    const bar = svg("rect", {
      class: "access-bar",
      x: 45 + (i + 0.1) * width,
      y: 185 - size,
      width: width * 0.8,
      height: size,
    });
    bar.append(svg("title", {}, captions[i]));
    return bar;
  });
  plot.append(
    axisLabel(45, 20, "Opens"),
    ...bars,
    axisLabel(45, 210, days[0]?.date ?? ""),
    axisLabel(625, 210, days.at(-1)?.date ?? "", true),
  );
  return plot;
}

export function localDateTime(timestamp) {
  const local = new Date(timestamp);
  const offset = local.getTimezoneOffset() * 60000;
  return new Date(local.getTime() - offset).toISOString().slice(0, 16);
}
