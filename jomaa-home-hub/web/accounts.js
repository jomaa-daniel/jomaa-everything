import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";
import { OwnerSession } from "./ui/accounts/session.js";
import { $, notify, bindLogin, mountPage } from "./ui/dom.js";
export { $, element, notify, when } from "./ui/dom.js";

export function mountOwnerPage(Controller, View) {
  const loading = $("page-loading"),
    login = $("login-section"),
    restricted = $("not-owner"),
    content = $("content");
  function show(active) {
    for (const section of [loading, login, restricted, content]) section.hidden = section !== active;
    $("logout").hidden = active !== restricted && active !== content;
  }
  const session = new OwnerSession(createJsonClient(), new RequestScope(), {
    loading: () => show(loading),
    signedOut: () => show(login),
    restricted: () => show(restricted),
    ready: () => show(content),
    error: (reason) => notify(reason.message),
  });
  const view = new View();
  const page = new Controller(session, view);
  view.bind(page);
  const open = (credentials) => session.open(page, credentials);
  bindLogin(open);
  $("logout").onclick = () => session.signOut();
  mountPage(open, () => session.close());
}
