const permissions = ({ owner, scopes }) => ({
  manage: Boolean(owner || scopes.includes("manage")),
  health: Boolean(owner || scopes.includes("devices")),
});

export class ManageController {
  #scope;
  #fetch;
  #save;
  #authenticate;
  #gateway;
  #createCatalog;
  #catalog;
  #access;
  #saving;
  #stale;
  constructor({ operations, gateway, createCatalog }) {
    this.#scope = operations;
    this.#fetch = operations.operation();
    this.#save = operations.operation();
    this.#authenticate = operations.operation();
    this.#gateway = gateway;
    this.#createCatalog = createCatalog;
    this.reset();
  }
  get catalog() {
    return this.#catalog;
  }
  get access() {
    return this.#access;
  }
  get pending() {
    return this.#saving;
  }
  get stale() {
    return this.#stale;
  }
  get locked() {
    return this.#saving || this.#stale;
  }
  reset() {
    this.#scope.reset();
    this.#catalog = this.#createCatalog();
    this.#access = { health: false, manage: false };
    this.#stale = this.#saving = false;
  }
  async load(publish) {
    const request = this.#fetch.begin();
    try {
      await this.#gateway.prepare(request.signal);
      if (!request.isCurrent()) return false;
      const actor = await this.#gateway.session(request.signal);
      if (!request.isCurrent()) return false;
      const access = permissions(actor);
      if (!access.manage && !access.health)
        throw Object.assign(new Error("Your account has no device access. Ask the hub owner to grant it."), {
          status: 403,
          missingAccess: true,
        });
      const result = access.manage ? await this.#gateway.catalog(request.signal) : null;
      if (!request.isCurrent()) return false;
      if (result) this.#catalog.load(result);
      else if (this.#access.manage) this.#catalog = this.#createCatalog();
      if (!access.health) this.#catalog.clearHealth();
      this.#access = access;
      await publish(request);
      if (!request.isCurrent()) return false;
      this.#stale = false;
      return true;
    } catch (error) {
      if (request.isCurrent()) throw error;
      return false;
    } finally {
      request.finish();
    }
  }
  async save(change, { onStart, onWrite, reload }) {
    if (this.locked) return null;
    const operation = this.#save.begin();
    this.#saving = true;
    try {
      onStart();
      await this.#gateway.save(change, operation.signal);
      if (!operation.isCurrent()) return null;
      onWrite();
      try {
        const refreshed = await reload();
        return refreshed && operation.isCurrent() ? { refreshError: null } : null;
      } catch (error) {
        if (!operation.isCurrent()) return null;
        if (error.status === 401 || error.status === 403) throw error;
        this.#stale = true;
        return { refreshError: error };
      }
    } catch (error) {
      if (operation.isCurrent()) throw error;
      return null;
    } finally {
      if (operation.isCurrent()) this.#saving = false;
      operation.finish();
    }
  }
  signIn(credentials) {
    return this.#changeSession((signal) => this.#gateway.login(credentials, signal), false);
  }
  signOut() {
    return this.#changeSession((signal) => this.#gateway.logout(signal), true);
  }
  async #changeSession(send, leaving) {
    this.#fetch.cancel();
    this.#save.cancel();
    this.#saving = leaving;
    const operation = this.#authenticate.begin();
    try {
      await send(operation.signal);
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
