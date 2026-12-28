export class ManageController {
  #gateway;
  #operations;
  #createCatalog;
  #access = { manage: false, health: false };
  #catalog;
  #saving = false;
  #stale = false;

  constructor({ gateway, operations, createCatalog }) {
    this.#gateway = gateway;
    this.#operations = operations;
    this.#createCatalog = createCatalog;
    this.#catalog = createCatalog();
  }

  get access() {
    return this.#access;
  }

  get catalog() {
    return this.#catalog;
  }

  get pending() {
    return this.#saving;
  }

  get stale() {
    return this.#stale;
  }

  reset() {
    this.#operations.reset();
    this.#catalog = this.#createCatalog();
    this.#access = { manage: false, health: false };
    this.#saving = false;
    this.#stale = false;
  }

  async load(publish) {
    const operation = this.#operations.begin("catalog");
    try {
      await this.#gateway.prepare(operation.signal);
      if (!operation.isCurrent()) return false;
      const session = await this.#gateway.session(operation.signal);
      if (!operation.isCurrent()) return false;
      const access = {
        manage: session.owner || session.scopes.includes("manage"),
        health: session.owner || session.scopes.includes("devices"),
      };
      if (!access.manage && !access.health) {
        throw Object.assign(new Error("Your account has no device access. Ask the hub owner to grant it."), {
          status: 403,
          missingAccess: true,
        });
      }
      const catalog = access.manage ? await this.#gateway.catalog(operation.signal) : null;
      if (!operation.isCurrent()) return false;
      if (catalog) this.#catalog.load(catalog);
      else if (this.#access.manage) this.#catalog = this.#createCatalog();
      else this.#catalog.types = [];
      this.#access = access;
      if (!access.health) this.#catalog.clearHealth();
      await publish(operation);
      if (!operation.isCurrent()) return false;
      this.#stale = false;
      return true;
    } catch (error) {
      if (operation.isCurrent()) throw error;
      return false;
    } finally {
      operation.finish();
    }
  }

  async save(change, { onStart, onWrite, reload }) {
    if (this.#saving || this.#stale) return null;
    const operation = this.#operations.begin("save");
    this.#saving = true;
    try {
      onStart();
      await this.#gateway.save(change, operation.signal);
      if (!operation.isCurrent()) return null;
      onWrite();
      try {
        if (!(await reload()) || !operation.isCurrent()) return null;
      } catch (error) {
        if (!operation.isCurrent()) return null;
        if (error.status === 401 || error.status === 403) throw error;
        this.#stale = true;
        return { refreshError: error };
      }
      return { refreshError: null };
    } catch (error) {
      if (operation.isCurrent()) throw error;
      return null;
    } finally {
      if (operation.isCurrent()) this.#saving = false;
      operation.finish();
    }
  }

  async authenticate(action, data) {
    this.#operations.cancel("catalog");
    this.#operations.cancel("save");
    this.#saving = action === "logout";
    const operation = this.#operations.begin("authentication");
    try {
      await this.#gateway.authenticate(action, data, operation.signal);
      return operation.isCurrent();
    } catch (error) {
      if (operation.isCurrent()) throw error;
      return false;
    } finally {
      if (operation.isCurrent()) this.#saving = false;
      operation.finish();
    }
  }
}
