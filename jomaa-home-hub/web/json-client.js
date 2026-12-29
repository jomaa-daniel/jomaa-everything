export class HttpError extends Error {
  constructor(status, message, retryable) {
    const detail = typeof message === "string" && message ? message : undefined;
    super(detail ?? "Request failed");
    this.detail = detail;
    this.status = status;
    this.retryable = retryable !== false && (status < 400 || status >= 500 || [408, 425, 429].includes(status));
  }
}

async function responseBody(response, method) {
  if (response.ok) {
    if (response.status === 204 || method === "HEAD") return;
    return response.json();
  }
  const payload = await response.json().catch(() => undefined);
  throw new HttpError(response.status, payload?.error, payload?.retryable);
}

export function createJsonClient({ fetch: send = globalThis.fetch, route = (path) => path } = {}) {
  async function request(path, { method = "GET", body, signal, ifMatch } = {}) {
    const options = { method, credentials: "same-origin", cache: "no-store", signal };
    if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    if (ifMatch !== undefined) (options.headers ??= {})["If-Match"] = ifMatch;
    return responseBody(await send(route(path), options), method);
  }
  const get = (path, signal) => request(path, { signal });
  const post = (path, body, signal) => request(path, { method: "POST", body, signal });
  return {
    request,
    get,
    post,
    patch: (path, body, signal) => request(path, { method: "PATCH", body, signal }),
    session: (signal) => get("/api/session", signal),
    login: (body, signal) => post("/api/login", body, signal),
    logout: (signal) => post("/api/logout", {}, signal),
  };
}
export const accessDenied = (error) => error.status === 401 || error.status === 403;
