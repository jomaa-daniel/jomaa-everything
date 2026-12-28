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
  open(page, login) {
    this.close();
    this.#view.loading();
    return this.#access.run(
      async (signal, request) => {
        if (login) await this.#client.login(login, signal);
        if (request.isCurrent()) return this.#client.session(signal);
      },
      async (session, request) => {
        if (session.owner !== true) return this.#view.restricted();
        this.#page = page;
        await page.load();
        if (request.isCurrent()) this.#view.ready();
      },
      (error) => {
        this.close();
        if (login || error.status !== 401) this.#view.error(error);
      },
    );
  }
  signOut() {
    return this.#access.run(
      this.#client.logout,
      () => this.close(),
      (error) => this.#reject(error),
    );
  }
  #reject(error, reject = this.#view.error) {
    if (error.status === 401) this.close();
    else return reject(error);
  }
  operation() {
    const { run, cancel } = this.#scope.operation();
    return {
      cancel,
      run: (request, accept, reject) =>
        this.#page &&
        run(
          (signal) => request((path, options) => this.#client.request(path, { ...options, signal })),
          accept,
          (error) => this.#reject(error, reject),
        ),
    };
  }
}
