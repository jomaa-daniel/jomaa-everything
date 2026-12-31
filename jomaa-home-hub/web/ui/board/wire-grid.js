// A route pays for distance, bends, crossing older wires and passing through a part.
export function wireGrid(origin, pitch, obstacles, formatted) {
  const columns = Math.max(1, Math.round(origin.width / pitch));
  const rows = Math.max(1, Math.round(origin.height / pitch));
  const size = columns * rows;
  const occupied = new Uint8Array(size);
  const weight = new Uint32Array(size);
  const row = (index) => Math.floor(index / columns);
  const col = (index) => index % columns;
  const horizontal = (index) => "H" + (col(index) + 0.5) * pitch;
  const vertical = (index) => "V" + (row(index) + 0.5) * pitch;

  function span(from, to, offset, count) {
    const margin = pitch * 0.8;
    return [
      Math.max(0, Math.ceil((from - offset - margin) / pitch - 0.5)),
      Math.min(count - 1, Math.floor((to - offset + margin) / pitch - 0.5)),
    ];
  }
  for (const obstacle of obstacles) {
    const [x0, x1] = span(obstacle.left, obstacle.right, origin.left, columns);
    const [y0, y1] = span(obstacle.top, obstacle.bottom, origin.top, rows);
    if (x0 > x1) continue;
    for (let y = y0; y <= y1; y++) weight.fill(columns + rows, y * columns + x0, y * columns + x1 + 1);
  }
  function cell({ x, y, left }) {
    const anchor = x / pitch - 0.5;
    const column = left === undefined ? Math.round(anchor) : left ? Math.floor(anchor) - 1 : Math.ceil(anchor) + 1;
    const clamp = (index, count) => Math.max(0, Math.min(index, count - 1));
    return clamp(Math.floor(y / pitch), rows) * columns + clamp(column, columns);
  }

  const cost = new Float64Array(size),
    step = new Int32Array(size);
  const directions = [-1, 1, -columns, columns];
  function route(start, goal) {
    cost.fill(Infinity);
    step.fill(0);
    const x = col(goal),
      y = row(goal);
    const distance = (index) => Math.abs(x - col(index)) + Math.abs(y - row(index));
    cost[start] = 0;
    const queue = new Map([[distance(start), [start]]]);
    while (queue.size) {
      const score = Math.min(...queue.keys());
      const stack = queue.get(score);
      const at = stack.pop();
      if (!stack.length) queue.delete(score);
      if (score !== cost[at] + distance(at)) continue;
      if (at === goal) break;
      for (const delta of directions) {
        const next = at + delta;
        if (next < 0 || next >= size || Math.abs(col(at) - col(next)) > 1) continue;
        const bend = step[at] && step[at] !== delta ? 3 : 0;
        const price = cost[at] + 1 + weight[next] + occupied[next] + bend;
        if (price >= cost[next]) continue;
        cost[next] = price;
        step[next] = delta;
        const estimate = price + distance(next);
        const bucket = queue.get(estimate);
        if (bucket) bucket.push(next);
        else queue.set(estimate, [next]);
      }
    }
    const path = [goal];
    occupied[goal] = 6;
    for (let at = goal; at !== start;) {
      if (!step[at]) throw new Error("No path between these grid points");
      at -= step[at];
      occupied[at] = 6;
      path.push(at);
    }
    return path.reverse();
  }
  return (from, to) => {
    const first = cell(from),
      last = cell(to);
    const track = route(first, last);
    const corners = track.filter((at, i) => i && i < track.length - 1 && step[at] !== step[track[i + 1]]);
    const commands = [`M${from.x} ${from.y}`];
    const across = formatted && to.left !== undefined && from.left !== to.left;
    if (across && new Set(corners.map(col)).size <= 1) {
      commands.push(horizontal(corners[0] ?? track[Math.floor(track.length / 2)]));
    } else {
      commands.push(horizontal(first), vertical(first));
      for (const at of [...corners, last]) {
        if (at !== first) commands.push(Math.abs(step[at]) === 1 ? horizontal(at) : vertical(at));
      }
    }
    return [...commands, "V" + to.y, "H" + to.x].join(" ");
  };
}
