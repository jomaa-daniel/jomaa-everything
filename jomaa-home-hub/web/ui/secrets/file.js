export class SecretFile {
  #name;
  #exists;
  #saved;
  get name() {
    return this.#name;
  }
  get exists() {
    return this.#exists;
  }
  #drafts = new Map();
  #revealed = new Map();
  #editing;
  constructor(summary) {
    this.#name = summary.file;
    this.refresh(summary);
  }
  refresh({ exists, keys }) {
    this.#exists = exists;
    this.#saved = new Map(keys.map((entry) => [entry.key, entry]));
    this.#revealed.clear();
    this.cancel();
  }
  get count() {
    return this.#drafts.size;
  }
  get entries() {
    const names = new Set([...this.#saved.keys(), ...this.#drafts.keys()]);
    return Array.from(names, (key) => ({
      key,
      summary: this.#saved.get(key),
      change: this.#drafts.get(key),
      editing: this.#editing === key,
      shown: this.#revealed.get(key),
    }));
  }
  get changes() {
    return Array.from(this.#drafts.values());
  }
  matches(sent) {
    return sent.length === this.count && sent.every((change) => this.#drafts.get(change.key) === change);
  }
  acknowledge(sent) {
    for (const change of sent) {
      if (this.#drafts.get(change.key) === change) this.#drafts.delete(change.key);
      this.hide(change.key);
    }
  }
  canReveal(key) {
    return this.exists && this.#saved.has(key) && !this.#drafts.has(key);
  }
  show(key, value) {
    if (this.canReveal(key)) this.#revealed.set(key, value);
  }
  hide(key) {
    this.#revealed.delete(key);
  }
  edit(key) {
    this.#editing = key;
  }
  cancel() {
    this.#editing = undefined;
  }
  #stage(change) {
    this.#drafts.set(change.key, Object.freeze(change));
    this.cancel();
  }
  keep(key, value) {
    this.#stage({ key, value });
  }
  remove(key) {
    this.#stage({ key, delete: true });
  }
  undo(key) {
    this.#drafts.delete(key);
    this.cancel();
  }
  discard() {
    this.#drafts.clear();
    this.cancel();
  }
  add(key, value) {
    if (this.#saved.has(key) || this.#drafts.has(key)) return false;
    this.keep(key, value);
    return true;
  }
  close() {
    this.discard();
    this.#revealed.clear();
  }
}
