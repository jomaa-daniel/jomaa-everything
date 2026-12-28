// Route orthogonal wires through the visible grid. Equal-cost arrivals share a stack for each priority.
class Frontier {
  #buckets = new Map();
  #next = Infinity;
  add(cell, priority) {
    if (!this.#buckets.has(priority)) this.#buckets.set(priority, []);
    this.#buckets.get(priority).push(cell);
    this.#next = Math.min(this.#next, priority);
  }
  take() {
    const priority = this.#next;
    const stack = this.#buckets.get(priority);
    if (!stack) return null;
    const cell = stack.pop();
    if (stack.length === 0) {
      this.#buckets.delete(priority);
      this.#next = this.#buckets.size ? priority + 1 : Infinity;
      while (this.#buckets.size && !this.#buckets.has(this.#next)) this.#next++;
    }
    return { cell, priority };
  }
}

class Tracks {
  constructor(origin, pitch, obstacles) {
    this.pitch = pitch;
    const count = (span) => Math.max(1, Math.round(span / pitch));
    this.width = count(origin.width);
    this.height = count(origin.height);
    this.cost = new Uint32Array(this.width * this.height);
    this.used = new Set();
    const padding = pitch * 0.8;
    const interval = (low, high, anchor, size) => [
      Math.max(0, Math.ceil((low - anchor - padding) / pitch - 0.5)),
      Math.min(size, Math.floor((high - anchor + padding) / pitch - 0.5) + 1),
    ];
    for (const rect of obstacles) {
      const [left, right] = interval(rect.left, rect.right, origin.left, this.width);
      const [top, bottom] = interval(rect.top, rect.bottom, origin.top, this.height);
      if (left >= right) continue;
      for (let y = top; y < bottom; y++) {
        const offset = y * this.width;
        this.cost.fill(this.width + this.height, offset + left, offset + right);
      }
    }
  }
  row(cell) {
    return Math.floor(cell / this.width);
  }
  column(cell) {
    return cell % this.width;
  }
  x(cell) {
    return (this.column(cell) + 0.5) * this.pitch;
  }
  y(cell) {
    return (this.row(cell) + 0.5) * this.pitch;
  }
  anchor({ x, y, left }) {
    const clamp = (n, size) => Math.min(size - 1, Math.max(n, 0));
    let col = x / this.pitch - 0.5;
    if (left === undefined) col = Math.round(col);
    else col = left ? Math.floor(col) - 1 : Math.ceil(col) + 1;
    return this.width * clamp(Math.floor(y / this.pitch), this.height) + clamp(col, this.width);
  }
  find(start, goal) {
    const score = new Float64Array(this.cost.length).fill(Infinity);
    const direction = new Int32Array(this.cost.length);
    const endX = this.column(goal),
      endY = this.row(goal);
    const remaining = (at) => Math.abs(this.column(at) - endX) + Math.abs(this.row(at) - endY);
    const pending = new Frontier();
    score[start] = 0;
    pending.add(start, remaining(start));
    const offsets = [-1, 1, -this.width, this.width];
    for (let next = pending.take(); next; next = pending.take()) {
      const { cell, priority } = next;
      if (score[cell] + remaining(cell) !== priority) continue;
      if (cell === goal) break;
      for (const step of offsets) {
        const to = cell + step;
        if (to < 0 || to >= score.length || Math.abs(this.column(cell) - this.column(to)) > 1) continue;
        const turn = direction[cell] && step !== direction[cell] ? 3 : 0;
        const crossing = this.used.has(to) ? 6 : 0;
        const attempt = score[cell] + this.cost[to] + 1 + turn + crossing;
        if (attempt < score[to]) {
          direction[to] = step;
          score[to] = attempt;
          pending.add(to, attempt + remaining(to));
        }
      }
    }
    const points = [];
    for (let cursor = goal; ; cursor -= direction[cursor]) {
      points.push(cursor);
      this.used.add(cursor);
      if (cursor === start) break;
      if (!direction[cursor]) throw new Error("No path between these grid points");
    }
    return points.reverse();
  }
  draw(start, end, formatted) {
    const track = this.find(this.anchor(start), this.anchor(end));
    const corners = [];
    for (let i = 1; i < track.length - 1; i++) if (track[i + 1] + track[i - 1] !== 2 * track[i]) corners.push(track[i]);
    const commands = ["M" + start.x + " " + start.y];
    const across = formatted && start.left !== end.left && end.left !== undefined;
    if (across && corners.every((turn) => this.column(turn) === this.column(corners[0]))) {
      const at = corners[0] ?? track[Math.floor(track.length / 2)];
      commands.push("H" + this.x(at));
    } else {
      let prev = track[0];
      commands.push("H" + this.x(prev), "V" + this.y(prev));
      for (const at of [...corners, track.at(-1)]) {
        if (prev === at) continue;
        const horizontal = this.row(at) === this.row(prev);
        commands.push(horizontal ? "H" + this.x(at) : "V" + this.y(at));
        prev = at;
      }
    }
    commands.push("V" + end.y, "H" + end.x);
    return commands.join(" ");
  }
}

export function wireGrid(origin, pitch, obstacles, formatted) {
  const grid = new Tracks(origin, pitch, obstacles);
  return (from, to) => grid.draw(from, to, formatted);
}
