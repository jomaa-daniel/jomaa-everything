export const simulatorKey = Symbol();
const simulatorName = "simulator";
const storedKey = (key) => (key === simulatorKey ? simulatorName : key);

function read(key, decode) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? null : decode(value);
  } catch {
    return null;
  }
}

export class BoardStorage {
  #account;
  constructor(username, node, notify) {
    this.#account = JSON.stringify(["pico", username, node]);
    this.notify = notify;
  }
  #write(key, value, warning) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      return true;
    } catch {
      if (warning) this.notify(warning, true);
      return false;
    }
  }
  select(board) {
    this.#write(this.#account, storedKey(board) || null);
  }
  selected() {
    return read(this.#account, (value) => (value === simulatorName ? simulatorKey : value));
  }
  draftKey(board) {
    return JSON.stringify([this.#account, "draft", board]);
  }
  drawingKey(board, simulated) {
    const address = [this.#account, "diagram", storedKey(board)];
    if (simulated) address.push(simulatorName);
    return JSON.stringify(address);
  }
  readDraft(board) {
    const draft = this.load(this.draftKey(board));
    if (!draft?.wiring) return null;
    return draft.installId === undefined || typeof draft.installId === "string" ? draft : null;
  }
  writeDraft(board, draft) {
    return this.#write(this.draftKey(board), draft, "This browser cannot save the wiring draft.");
  }
  load(key) {
    return read(key, JSON.parse);
  }
  save(key, drawing) {
    this.#write(key, drawing, "This browser cannot save the diagram.");
  }
}
