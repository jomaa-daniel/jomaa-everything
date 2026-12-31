const tokenKey = "jomaa-invite";
export class JoinSession {
  #client;
  #signIn;
  #request;
  #token;
  constructor(client, scope) {
    this.#client = client;
    this.#request = scope.operation();
    this.#token = location.hash.slice(1) || sessionStorage.getItem(tokenKey);
    if (location.hash) {
      sessionStorage.setItem(tokenKey, this.#token);
      history.replaceState(null, "", location.pathname);
    }
  }
  get current() {
    return !!this.#token && this.#token === sessionStorage.getItem(tokenKey);
  }
  close() {
    this.#request.cancel();
    this.#signIn = undefined;
  }
  #submit(path, fields, accept) {
    if (!this.current) return null;
    return this.#request.run(
      (signal) => this.#client.post(path, { token: this.#token, ...fields }, signal),
      (result) => {
        if (!this.current) return;
        accept?.(result);
        return result;
      },
      (error) => {
        if (error.status === 404 && this.current) sessionStorage.removeItem(tokenKey);
        throw error;
      },
    );
  }
  check() {
    return this.#submit("/api/invites/check");
  }
  claim(username, password) {
    return this.#submit("/api/join", { username, password }, ({ destinations, account }) => {
      sessionStorage.removeItem(tokenKey);
      if (!destinations.length) return;
      this.#signIn = (destination) => {
        if (!destinations.includes(destination)) return;
        return this.#request.run(
          (signal) => this.#client.login({ username: account.username, password }, signal),
          () => {
            this.close();
            location.replace(destination.href);
          },
        );
      };
    });
  }
  enter(destination) {
    return this.#signIn?.(destination);
  }
}
