import { $ } from "../dom.js";
import { Credentials } from "./credentials.js";
import { deviceSources } from "../devices/actions.js";

export function bindEnrollment({ gateway, refresh, choose, scope, fail }) {
  const credential = new Credentials();
  const issue = scope.operation(),
    update = scope.operation();
  const dialog = $("enroll-dialog"),
    form = $("enroll-form"),
    errors = $("enroll-error");
  const submit = form.querySelector("button:not([type=button])");
  let selected;
  $("manual-enroll").onclick = () => {
    $("discover-dialog").close();
    errors.replaceChildren();
    dialog.showModal();
  };
  $("cancel-enroll").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    submit.disabled = true;
    const details = {
      id: $("enroll-id").value,
      name: $("enroll-name").value,
      intervalSeconds: Number($("enroll-interval").value),
    };
    void issue.run(
      () => gateway.enroll(details),
      (result, request) => {
        dialog.close();
        form.reset();
        credential.show(result);
        return choose(request, deviceSources.health.key(result.device.id));
      },
      (error) => fail(error, () => (errors.textContent = error.message)),
      () => (submit.disabled = false),
    );
  };
  function change(question, send, accept) {
    if (!selected || !confirm(question)) return;
    return update.run(
      () => send(selected),
      (result) => {
        accept?.(result);
        return refresh();
      },
      fail,
    );
  }
  $("rotate").onclick = () =>
    change("Replace this credential? The device will need to be provisioned again.", gateway.rotate, (result) =>
      credential.show(result),
    );
  $("revoke").onclick = () =>
    change("Revoke this device's access? It will stop reporting health. History will be kept.", gateway.revoke);
  function select(id) {
    if (selected !== id) update.cancel();
    selected = id;
  }
  function close() {
    select(undefined);
    issue.cancel();
    credential.close();
    dialog.close();
    form.reset();
    submit.disabled = false;
  }
  return { select, close };
}
