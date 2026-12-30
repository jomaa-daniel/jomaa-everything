import { accessDenied, HttpError } from "./json-client.js";
import { permissions } from "./ui/access.js";

function deviceAccess(actor) {
  const { manage, health } = permissions(actor);
  if (manage || health) return { manage, health };
  const error = new HttpError(403, "Your account has no device access. Ask the hub owner to grant it.");
  error.missingAccess = true;
  throw error;
}

export class ManageController {
  #services;
  #read;
  #write;
  #access;
  #catalog;
  #pending;
  #stale;
  constructor(services) {
    this.#services = services;
    this.#read = services.operations.operation();
    this.#write = services.operations.operation();
    this.reset();
  }
  get catalog() {
    return this.#catalog;
  }
  get access() {
    return this.#access;
  }
  get pending() {
    return this.#pending;
  }
  get stale() {
    return this.#stale;
  }
  get locked() {
    return this.#pending || this.#stale;
  }
  reset() {
    this.#services.operations.reset();
    this.#catalog = this.#services.createCatalog();
    this.#access = { health: false, manage: false };
    this.#stale = this.#pending = false;
  }
  async load(publish) {
    const { gateway, createCatalog } = this.#services;
    const result = await this.#read.run(
      async (signal) => {
        await gateway.prepare(signal);
        signal.throwIfAborted();
        const access = deviceAccess(await gateway.session(signal));
        signal.throwIfAborted();
        const catalog = access.manage ? await gateway.catalog(signal) : null;
        return { access, catalog };
      },
      async ({ access, catalog }, request) => {
        if (catalog) this.#catalog.load(catalog);
        else if (this.#access.manage) this.#catalog = createCatalog();
        if (!access.health) this.#catalog.clearHealth();
        this.#access = access;
        await publish(request);
        if (!request.isCurrent()) return false;
        this.#stale = false;
        return true;
      },
    );
    return !!result;
  }
  async save(change, { onStart, onWrite, reload }) {
    if (this.locked || !change.allowed(this.access)) return null;
    this.#pending = true;
    const result = await this.#write.run(
      (signal) => {
        onStart();
        return this.#services.gateway.save(change, signal);
      },
      async (_, request) => {
        onWrite();
        try {
          if ((await reload()) && request.isCurrent()) return { refreshError: null };
        } catch (error) {
          if (!request.isCurrent()) return;
          if (accessDenied(error)) throw error;
          this.#stale = true;
          return { refreshError: error };
        }
      },
      undefined,
      () => (this.#pending = false),
    );
    return result ?? null;
  }
  signIn(credentials) {
    return this.#authenticate((signal) => this.#services.gateway.login(credentials, signal));
  }
  signOut() {
    return this.#authenticate((signal) => this.#services.gateway.logout(signal));
  }
  async #authenticate(send) {
    this.#read.cancel();
    this.#pending = true;
    return !!(await this.#write.run(
      send,
      () => true,
      undefined,
      () => (this.#pending = false),
    ));
  }
}
