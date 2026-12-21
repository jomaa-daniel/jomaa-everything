export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createJsonClient({ fetch: fetchImpl = globalThis.fetch, route = (path) => path } = {}) {
  return {
    async request(path, { method = "GET", body, signal } = {}) {
      const response = await fetchImpl(route(path), {
        method,
        credentials: "same-origin",
        cache: "no-store",
        signal,
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => undefined);
        throw new HttpError(response.status, result?.error || "Request failed");
      }
      if (response.status === 204 || method === "HEAD") return undefined;
      return response.json();
    },
  };
}
