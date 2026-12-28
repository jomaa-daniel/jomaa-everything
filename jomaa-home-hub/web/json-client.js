export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function responseBody(response, method) {
  if (response.ok) {
    if (response.status === 204 || method === "HEAD") return;
    return response.json();
  }
  const payload = await response.json().catch(() => undefined);
  throw new HttpError(response.status, payload?.error || "Request failed");
}

export function createJsonClient({ fetch: send = globalThis.fetch, route = (path) => path } = {}) {
  return {
    async request(path, { method = "GET", body, signal } = {}) {
      const options = { method, credentials: "same-origin", cache: "no-store", signal };
      if (body !== undefined) {
        options.headers = { "Content-Type": "application/json" };
        options.body = JSON.stringify(body);
      }
      return responseBody(await send(route(path), options), method);
    },
  };
}
