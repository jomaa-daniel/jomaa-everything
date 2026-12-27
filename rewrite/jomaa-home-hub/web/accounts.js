import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";
import { OwnerSession } from "./ui/accounts/session.js";
import { $, notify } from "./ui/dom.js";
export { $, element, notify, when } from "./ui/dom.js";

export function mountOwnerPage(create) {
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
  const page = create(session);
  const start = () => session.open(page);
  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    const password = $("password").value;
    $("password").value = "";
    try {
      notify("");
      await session.signIn(password, page);
    } finally {
      button.disabled = false;
    }
  });
  $("logout").addEventListener("click", () => session.signOut());
  window.addEventListener("pagehide", () => session.close());
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void start();
  });
  void start();
}
