import { accessDenied } from "./json-client.js";
import { permissions } from "./ui/access.js";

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
    const loaded = await this.#fetch.run(
      async (signal, request) => {
        await this.#gateway.prepare(signal);
        if (!request.isCurrent()) return;
        const actor = await this.#gateway.session(signal);
        if (!request.isCurrent()) return;
        const { manage, health } = permissions(actor);
        if (!manage && !health)
          throw Object.assign(new Error("Your account has no device access. Ask the hub owner to grant it."), {
            status: 403,
            missingAccess: true,
          });
        const result = manage ? await this.#gateway.catalog(signal) : null;
        if (!request.isCurrent()) return;
        if (result) this.#catalog.load(result);
        else if (this.#access.manage) this.#catalog = this.#createCatalog();
        if (!health) this.#catalog.clearHealth();
        this.#access = { manage, health };
        await publish(request);
        return true;
      },
      () => {
        this.#stale = false;
        return true;
      },
    );
    return !!loaded;
  }
  async save(change, { onStart, onWrite, reload }) {
    if (this.locked || !change.allowed(this.#access)) return null;
    this.#saving = true;
    const result = await this.#save.run(
      (signal) => {
        onStart();
        return this.#gateway.save(change, signal);
      },
      async (_, operation) => {
        onWrite();
        try {
          return (await reload()) && operation.isCurrent() ? { refreshError: null } : null;
        } catch (error) {
          if (!operation.isCurrent()) return null;
          if (accessDenied(error)) throw error;
          this.#stale = true;
          return { refreshError: error };
        }
      },
      undefined,
      () => (this.#saving = false),
    );
    return result ?? null;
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
    const active = await this.#authenticate.run(
      send,
      () => true,
      undefined,
      () => (this.#saving = false),
    );
    return !!active;
  }
}
