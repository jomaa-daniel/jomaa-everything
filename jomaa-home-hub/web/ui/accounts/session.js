export class OwnerSession {
  #active;
  #auth;
  #scope;
  #client;
  #view;
  constructor(client, scope, view) {
    this.#client = client;
    this.#scope = scope;
    this.#auth = scope.operation();
    this.#view = view;
  }
  close() {
    const active = this.#active;
    this.#active = undefined;
    this.#scope.reset();
    active?.close();
    this.#view.signedOut();
  }
  open(page, login) {
    this.close();
    const { session, login: authenticate } = this.#client;
    const view = this.#view;
    view.loading();
    return this.#auth.run(
      async (signal) => {
        if (login) await authenticate(login, signal);
        signal.throwIfAborted();
        return session(signal);
      },
      async ({ owner }, request) => {
        if (owner !== true) return view.restricted();
        this.#active = page;
        await page.load();
        if (request.isCurrent()) view.ready();
      },
      (error) => {
        this.close();
        if (login || error.status !== 401) view.error(error);
      },
    );
  }
  #reject(error, report = this.#view.error) {
    return error.status === 401 ? this.close() : report(error);
  }
  signOut() {
    return this.#auth.run(
      this.#client.logout,
      () => this.close(),
      (error) => this.#reject(error),
    );
  }
  operation() {
    const operation = this.#scope.operation();
    const request = (signal) => (path, options) => this.#client.request(path, { ...options, signal });
    return {
      cancel: operation.cancel,
      run: (send, accept, fail) => {
        if (!this.#active) return;
        return operation.run(
          (signal) => send(request(signal)),
          accept,
          (error) => this.#reject(error, fail),
        );
      },
    };
  }
}
