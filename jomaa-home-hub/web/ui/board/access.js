import { bindLogin, mountPage } from "../dom.js";
import { $, notice, denied } from "./dom.js";
import { permissions } from "../access.js";
import { RequestScope } from "/home/request-scope.js";

export function bindAccess(client, page, link) {
  const params = new URLSearchParams(location.search);
  const node = params.get("node"),
    requested = params.get("board");
  if (node !== null) {
    const destination = new URL(link.href);
    destination.searchParams.set("node", node);
    link.href = destination.href;
  }
  const auth = new RequestScope().operation();
  const login = $("login-section"),
    logout = $("logout");
  function close() {
    auth.cancel();
    page.close();
    login.hidden = false;
    logout.hidden = link.hidden = true;
  }
  function fail(error, fatal = false) {
    if (fatal || denied(error)) close();
    notice(error.message, true);
  }
  function open(credentials) {
    return auth.run(
      async (signal) => {
        if (credentials) await client.login(credentials, signal);
        if (!signal.aborted) return client.session(signal);
      },
      (session, request) => {
        const { username, owner } = session;
        const { health: edit, shared } = permissions(session);
        login.hidden = true;
        logout.hidden = false;
        return page.open({ username, owner, edit, shared, node, requested }, fail, request);
      },
      (error) => fail(error, true),
    );
  }
  logout.onclick = () => {
    if (!page.canLeave("Discard unsaved connection changes and sign out?")) return;
    return auth.run(
      (signal) => client.logout(signal),
      () => {
        page.forget();
        close();
        notice("Signed out.");
      },
      fail,
    );
  };
  bindLogin(open);
  mountPage(() => open(), close);
}
