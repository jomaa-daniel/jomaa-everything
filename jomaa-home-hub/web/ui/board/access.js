import { $, notice, denied } from "./dom.js";
import { permissions } from "../access.js";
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
  const authentication = new RequestScope().operation();
  function clear() {
    authentication.cancel();
    page.close();
    link.hidden = true;
    $("login-section").hidden = false;
    $("logout").hidden = true;
  }
  function failed(error, close = false) {
    if (close || denied(error)) clear();
    notice(error.message, true);
  }
  function start(credentials) {
    return authentication.run(
      async (signal) => {
        if (credentials) {
          await client.request("/api/login", { method: "POST", body: credentials, signal });
          if (signal.aborted) return;
          $("password").value = "";
        }
        return client.request("/api/session", { signal });
      },
      ({ owner, scopes, username }, request) => {
        $("login-section").hidden = true;
        $("logout").hidden = false;
        const { health: edit, shared } = permissions({ owner, scopes });
        return page.open({ owner, username, node, requested, edit, shared }, failed, request);
      },
      (error) => failed(error, true),
    );
  }
  $("login-form").onsubmit = (event) => {
    event.preventDefault();
    const username = $("username").value.trim();
    void start({ ...(username && { username }), password: $("password").value });
  };
  $("logout").onclick = () => {
    if (page.canLeave())
      void authentication.run(
        (signal) => client.request("/api/logout", { method: "POST", signal }),
        () => {
          page.forget();
          clear();
          notice("Signed out.");
        },
        failed,
      );
  };
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void start();
  });
  void start();
}
