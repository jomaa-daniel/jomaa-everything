export class HttpError extends Error {
  constructor(status, message, retryable) {
    const detail = typeof message === "string" && message ? message : undefined;
    super(detail ?? "Request failed");
    this.detail = detail;
    this.status = status;
    this.retryable = retryable !== false && (status < 400 || status >= 500 || [408, 425, 429].includes(status));
  }
}

export function createJsonClient({ fetch: send = globalThis.fetch, route = (path) => path } = {}) {
  async function request(path, { method = "GET", body, signal, ifMatch } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (ifMatch !== undefined) headers["If-Match"] = ifMatch;
    const response = await send(route(path), {
      method,
      signal,
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => undefined);
      throw new HttpError(response.status, detail?.error, detail?.retryable);
    }
    if (response.status !== 204 && method !== "HEAD") return response.json();
  }
  const get = (path, signal) => request(path, { signal });
  function write(method) {
    return (path, body, signal) => request(path, { method, body, signal });
  }
  const post = write("POST");
  return {
    request,
    get,
    post,
    patch: write("PATCH"),
    session: (signal) => get("/api/session", signal),
    login: (body, signal) => post("/api/login", body, signal),
    logout: (signal) => post("/api/logout", {}, signal),
  };
}
export const accessDenied = (error) => error.status === 401 || error.status === 403;
