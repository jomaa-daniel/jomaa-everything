import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";
import { OwnerSession } from "./ui/accounts/session.js";
import { $, notify, bindLogin, mountPage } from "./ui/dom.js";
export { $, element, notify, when } from "./ui/dom.js";

export function mountOwnerPage(Controller, View) {
  const session = new OwnerSession(createJsonClient(), new RequestScope(), {
    loading: () => display({ loading: true }),
    signedOut: () => display({ signedOut: true }),
    restricted: () => display({ restricted: true }),
    ready: () => display({ ready: true }),
    error: (reason) => notify(reason.message),
  });
  function display({ loading, signedOut, restricted, ready }) {
    $("page-loading").hidden = !loading;
    $("login-section").hidden = !signedOut;
    $("not-owner").hidden = !restricted;
    $("content").hidden = !ready;
    $("logout").hidden = !restricted && !ready;
  }
  const view = new View();
  const page = new Controller(session, view);
  view.bind(page);
  bindLogin((credentials) => {
    notify("");
    return session.open(page, credentials);
  });
  $("logout").onclick = () => session.signOut();
  mountPage(
    () => session.open(page),
    () => session.close(),
  );
}
