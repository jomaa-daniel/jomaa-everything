const tokenKey = "jomaa-invite";

export class JoinSession {
  #client;
  #token;
  #credentials;
  #op;
  constructor(client, scope) {
    this.#client = client;
    this.#op = scope.operation();
    this.#token = location.hash.slice(1) || sessionStorage.getItem(tokenKey);
    if (location.hash) {
      sessionStorage.setItem(tokenKey, this.#token);
      history.replaceState(null, "", location.pathname);
    }
  }
  #retireToken() {
    this.#token = null;
    sessionStorage.removeItem(tokenKey);
  }
  close() {
    this.#op.cancel();
    this.#credentials = undefined;
  }
  async #post(path, body) {
    const request = this.#op.begin();
    try {
      const response = await this.#client.request(path, { method: "POST", body, signal: request.signal });
      if (request.isCurrent()) return response;
    } catch (reason) {
      if (!request.isCurrent()) return;
      if (reason.status === 404 && this.#token) this.#retireToken();
      throw reason;
    } finally {
      request.finish();
    }
  }
  check() {
    return this.#token ? this.#post("/api/invites/check", { token: this.#token }) : null;
  }
  async claim(username, password) {
    if (!this.#token) return;
    const result = await this.#post("/api/join", { token: this.#token, username, password });
    if (!result) return;
    this.#retireToken();
    if (result.destinations.length) this.#credentials = { username: result.account.username, password };
    return result;
  }
  async enter(destination) {
    if (!this.#credentials) return;
    const result = await this.#post("/api/login", this.#credentials);
    if (!result) return;
    this.close();
    location.replace(destination.href);
  }
}
