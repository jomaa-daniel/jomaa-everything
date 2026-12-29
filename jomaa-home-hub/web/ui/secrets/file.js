/** One editor per allowlisted file. Reveals belong to the current listing only. */
export class SecretFile {
  #changes = new Map();
  #reveals = new Map();
  #summary;
  #editing;
  constructor(summary) {
    this.#summary = summary;
  }
  get name() {
    return this.#summary.file;
  }
  get exists() {
    return this.#summary.exists;
  }
  get count() {
    return this.#changes.size;
  }
  get entries() {
    const saved = new Map(this.#summary.keys.map((item) => [item.key, item]));
    const keys = new Set([...saved.keys(), ...this.#changes.keys()]);
    return [...keys].map((key) => ({
      key,
      summary: saved.get(key),
      change: this.#changes.get(key),
      editing: key === this.#editing,
      shown: this.#reveals.get(key),
    }));
  }
  get changes() {
    return [...this.#changes.values()];
  }
  matches(changes) {
    return changes.length === this.count && changes.every((change) => this.#changes.get(change.key) === change);
  }
  acknowledge(changes) {
    for (const change of changes) {
      if (this.#changes.get(change.key) === change) this.#changes.delete(change.key);
      this.hide(change.key);
    }
  }
  canReveal(key) {
    return this.exists && !this.#changes.has(key) && this.#summary.keys.some((entry) => entry.key === key);
  }
  show(key, value) {
    this.#reveals.set(key, value);
  }
  hide(key) {
    this.#reveals.delete(key);
  }
  edit(key) {
    this.#editing = key;
  }
  cancel() {
    this.#editing = undefined;
  }
  keep(key, value) {
    this.#changes.set(key, Object.freeze({ key, value }));
    this.cancel();
  }
  remove(key) {
    this.#changes.set(key, Object.freeze({ key, delete: true }));
    this.cancel();
  }
  undo(key) {
    this.#changes.delete(key);
    this.cancel();
  }
  discard() {
    this.#changes.clear();
    this.cancel();
  }
  refresh(summary) {
    this.#summary = summary;
    this.#reveals.clear();
    this.cancel();
  }
  add(key, value) {
    if (this.#summary.keys.some((entry) => entry.key === key) || this.#changes.has(key)) return false;
    this.keep(key, value);
    return true;
  }
  close() {
    this.discard();
    this.#reveals.clear();
  }
}
