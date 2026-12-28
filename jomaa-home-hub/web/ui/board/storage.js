import { terminalFor } from "/debug/wiring-draft.js";

export const simulatorKey = "simulator";

export class BoardStorage {
  #key;
  constructor(username, node, notify) {
    this.#key = JSON.stringify(["pico", username, node]);
    this.notify = notify;
  }

  #read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  #write(key, value, problem) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      return true;
    } catch {
      if (problem) this.notify(problem, true);
      return false;
    }
  }
  selected() {
    return this.#read(this.#key);
  }
  select(key) {
    this.#write(this.#key, key || null);
  }
  draftKey(board) {
    return JSON.stringify([this.#key, "draft", board]);
  }

  readDraft(board, defaults) {
    const saved = this.load(this.draftKey(board));
    if (!saved?.wiring || (saved.installId !== undefined && typeof saved.installId !== "string")) return null;
    if (!Object.keys(defaults).every((key) => typeof saved.wiring[key]?.enabled === "boolean")) return null;
    return saved;
  }

  writeDraft(board, snapshot) {
    return this.#write(this.draftKey(board), snapshot, "This browser cannot save the wiring draft.");
  }
  drawingKey(board, simulated) {
    return JSON.stringify([this.#key, "diagram", board, ...(simulated ? [simulatorKey] : [])]);
  }

  load(key) {
    try {
      return JSON.parse(this.#read(key));
    } catch {
      return null;
    }
  }

  save(key, drawing) {
    this.#write(key, drawing, "This browser cannot save the diagram.");
  }
}

export function readPart(item, library) {
  if (!item || !Object.hasOwn(library, item.kind) || !/^part-[0-9a-f-]+$/.test(item.id)) return false;
  if (item.signal !== undefined && (!terminalFor(item.signal) || item.signal !== item.rail)) return false;
  return !library[item.kind].inline || typeof item.rail === "string";
}
