import { $, notice, denied } from "./dom.js";
import { RequestScope } from "/home/request-scope.js";

export function bindAccess(client, page, link) {
  const locationUrl = new URL(location.href);
  const node = locationUrl.searchParams.get("node");
  const requested = locationUrl.searchParams.get("board");
  if (node !== null) {
    const url = new URL(link.href);
    url.searchParams.set("node", node);
    link.href = url;
  }
  const scope = new RequestScope();
  const authentication = scope.operation();

  function clear() {
    scope.reset();
    page.close();
    link.hidden = true;
    $("login-section").hidden = false;
    $("logout").hidden = true;
  }
  function failed(error, close = false) {
    if (close || denied(error)) clear();
    notice(error.message, true);
  }
  async function start(credentials) {
    const request = authentication.begin();
    try {
      const { signal } = request;
      if (credentials) {
        await client.request("/api/login", { method: "POST", body: credentials, signal });
        if (!request.isCurrent()) return;
        $("password").value = "";
      }
      const session = await client.request("/api/session", { signal });
      if (!request.isCurrent()) return;
      const access = {
        owner: session.owner,
        edit: session.owner || session.scopes.includes("devices"),
        shared: session.owner || session.scopes.includes("pico"),
        username: session.username,
        node,
        requested,
      };
      $("login-section").hidden = true;
      $("logout").hidden = false;
      await page.open(access, failed, request);
    } catch (error) {
      if (request.isCurrent()) {
        clear();
        notice(error.message, true);
      }
    } finally {
      request.finish();
    }
  }
  $("login-form").onsubmit = (event) => {
    event.preventDefault();
    const username = $("username").value.trim();
    void start({ ...(username && { username }), password: $("password").value });
  };
  $("logout").onclick = async () => {
    if (!page.canLeave()) return;
    const request = authentication.begin();
    try {
      await client.request("/api/logout", { method: "POST", signal: request.signal });
      if (!request.isCurrent()) return;
      page.forget();
      clear();
      notice("Signed out.");
    } catch (error) {
      if (request.isCurrent()) failed(error);
    } finally {
      request.finish();
    }
  };
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void start();
  });
  void start();
}
