export function wireGrid(origin, pitch, obstacles, formatted) {
  const columns = Math.max(1, Math.round(origin.width / pitch));
  const rows = Math.max(1, Math.round(origin.height / pitch));
  const cells = columns * rows;
  const clearance = pitch * 0.8;
  const occupied = new Uint8Array(cells);
  const used = new Uint8Array(cells);
  const dot = (index) => (index + 0.5) * pitch;
  const column = (cell) => cell % columns;
  const row = (cell) => Math.floor(cell / columns);
  const clamp = (n, count) => Math.max(0, Math.min(count - 1, n));
  for (const box of obstacles) {
    const first = Math.ceil((box.left - origin.left - clearance) / pitch - 0.5);
    const last = Math.floor((box.right - origin.left + clearance) / pitch - 0.5);
    for (let y = 0; y < rows; y++) {
      if (dot(y) < box.top - origin.top - clearance || dot(y) > box.bottom - origin.top + clearance) continue;
      occupied.fill(1, y * columns + Math.max(0, first), y * columns + Math.min(columns, last + 1));
    }
  }
  function anchor(point) {
    const x = point.x / pitch - 0.5;
    const start = point.left === undefined ? Math.round(x) : point.left ? Math.floor(x - 1) : Math.ceil(x + 1);
    return clamp(Math.floor(point.y / pitch), rows) * columns + clamp(start, columns);
  }
  // A* on four neighbours. Crossing a wire costs more than bending around it.
  function route(start, end) {
    const distance = (cell) => Math.abs(column(cell) - column(end)) + Math.abs(row(cell) - row(end));
    const cost = new Float64Array(cells).fill(Infinity);
    const parent = new Int32Array(cells).fill(-1);
    const buckets = [];
    let priority = distance(start);
    cost[start] = 0;
    buckets[priority] = [start];
    while (priority < buckets.length) {
      const current = buckets[priority]?.pop();
      if (current === undefined) {
        priority++;
        continue;
      }
      if (cost[current] + distance(current) !== priority) continue;
      if (current === end) break;
      for (const next of [current - 1, current + 1, current - columns, current + columns]) {
        if (next < 0 || next >= cells || Math.abs(column(next) - column(current)) > 1) continue;
        const bend = parent[current] !== -1 && next - current !== current - parent[current];
        const score = cost[current] + 1 + (bend ? 3 : 0) + (used[next] ? 6 : 0) + (occupied[next] ? columns + rows : 0);
        if (score >= cost[next]) continue;
        cost[next] = score;
        parent[next] = current;
        (buckets[score + distance(next)] ??= []).push(next);
      }
    }
    const track = [];
    for (let cell = end; cell !== -1; cell = parent[cell]) {
      used[cell] = 1;
      track.push(cell);
    }
    return track.reverse();
  }
  return (from, to) => {
    const start = anchor(from);
    const end = anchor(to);
    const track = route(start, end);
    if (formatted && from.left !== to.left && to.left !== undefined) {
      const turns = track.filter((cell, i) => i && i < track.length - 1 && cell - track[i - 1] !== track[i + 1] - cell);
      const bend = turns.find((cell) => row(cell) !== row(start)) ?? turns[0] ?? track[Math.floor(track.length / 2)];
      if (turns.every((cell) => column(cell) === column(bend))) {
        return `M${from.x} ${from.y} H${dot(column(bend))} V${to.y} H${to.x}`;
      }
    }
    let d = `M${from.x} ${from.y} H${dot(column(track[0]))} V${dot(row(track[0]))}`;
    for (let i = 1; i < track.length; i++) {
      const step = track[i] - track[i - 1];
      if (track[i + 1] - track[i] === step) continue;
      d += Math.abs(step) === 1 ? ` H${dot(column(track[i]))}` : ` V${dot(row(track[i]))}`;
    }
    return d + ` V${to.y} H${to.x}`;
  };
}
