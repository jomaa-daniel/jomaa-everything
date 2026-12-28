import { terminalFor } from "/debug/wiring-draft.js";

export const simulatorKey = "simulator";

export class BoardStorage {
  #key;
  constructor(username, node, notify) {
    this.#key = JSON.stringify(["pico", username, node]);
    this.notify = notify;
  }

  selected() {
    try {
      return localStorage.getItem(this.#key);
    } catch {
      return null;
    }
  }

  select(key) {
    try {
      if (key) localStorage.setItem(this.#key, key);
      else localStorage.removeItem(this.#key);
    } catch {
      // Selection memory is optional.
    }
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
    try {
      const key = this.draftKey(board);
      if (snapshot) localStorage.setItem(key, JSON.stringify(snapshot));
      else localStorage.removeItem(key);
      return true;
    } catch {
      this.notify("This browser cannot save the wiring draft.", true);
      return false;
    }
  }

  drawingKey(board, simulated) {
    return JSON.stringify([this.#key, "diagram", board, ...(simulated ? [simulatorKey] : [])]);
  }

  load(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  save(key, drawing) {
    try {
      localStorage.setItem(key, JSON.stringify(drawing));
    } catch {
      this.notify("This browser cannot save the diagram.", true);
    }
  }
}

export function readPart(item, library) {
  if (!item || !Object.hasOwn(library, item.kind) || !/^part-[0-9a-f-]+$/.test(item.id)) return false;
  if (item.signal !== undefined && (!terminalFor(item.signal) || item.signal !== item.rail)) return false;
  return !library[item.kind].inline || typeof item.rail === "string";
}
