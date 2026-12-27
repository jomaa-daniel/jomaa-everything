/** All work started by an owner page belongs to its current session. */
export class OwnerSession {
  #scope;
  #client;
  #view;
  #page;
  #access;
  constructor(client, scope, view) {
    this.#scope = scope;
    this.#client = client;
    this.#view = view;
    this.#access = scope.operation();
  }
  close() {
    this.#scope.reset();
    this.#page?.close();
    this.#page = undefined;
    this.#view.signedOut();
  }
  async #enter(page, login) {
    this.close();
    const read = this.#access.begin();
    this.#view.loading();
    try {
      if (login) await this.#client.request("/api/login", { method: "POST", body: login, signal: read.signal });
      if (!read.isCurrent()) return;
      const session = await this.#client.request("/api/session", { signal: read.signal });
      if (!read.isCurrent()) return;
      if (!session.owner) {
        this.#view.restricted();
        return;
      }
      this.#page = page;
      await page.load();
      if (read.isCurrent()) this.#view.ready();
    } catch (error) {
      if (!read.isCurrent()) return;
      this.close();
      if (login || error.status !== 401) this.#view.error(error);
    } finally {
      read.finish();
    }
  }
  open(page) {
    return this.#enter(page);
  }
  signIn(password, page) {
    return this.#enter(page, { password });
  }
  async signOut() {
    const signingOut = this.#access.begin();
    try {
      await this.#client.request("/api/logout", { method: "POST", body: {}, signal: signingOut.signal });
      if (signingOut.isCurrent()) this.close();
    } catch (error) {
      if (!signingOut.isCurrent()) return;
      if (error.status === 401) this.close();
      else this.#view.error(error);
    } finally {
      signingOut.finish();
    }
  }
  operation() {
    const handle = this.#scope.operation();
    return {
      cancel: () => handle.cancel(),
      run: async (request, accept, reject = this.#view.error) => {
        if (!this.#page) return;
        const op = handle.begin();
        try {
          const result = await request((path, options = {}) =>
            this.#client.request(path, { ...options, signal: op.signal }),
          );
          if (op.isCurrent()) return await accept(result);
        } catch (error) {
          if (!op.isCurrent()) return;
          if (error.status === 401) this.close();
          else await reject(error);
        } finally {
          op.finish();
        }
      },
    };
  }
}
