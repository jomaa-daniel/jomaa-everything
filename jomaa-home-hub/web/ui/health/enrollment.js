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
  let issuing = false;
  function busy(value) {
    issuing = value;
    for (const field of form.elements) field.disabled = value;
  }
  dialog.oncancel = (event) => {
    if (issuing) event.preventDefault();
  };
  let selected;
  $("manual-enroll").onclick = () => {
    if (issuing) return;
    $("discover-dialog").close();
    errors.replaceChildren();
    dialog.showModal();
  };
  $("cancel-enroll").onclick = () => {
    if (!issuing) dialog.close();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (issuing || !dialog.open) return;
    busy(true);
    const details = {
      id: $("enroll-id").value,
      name: $("enroll-name").value,
      intervalSeconds: Number($("enroll-interval").value),
    };
    void issue.run(
      (signal) => gateway.enroll(details, signal),
      (result, request) => {
        dialog.close();
        form.reset();
        credential.show(result);
        return choose(request, deviceSources.health.key(result.device.id));
      },
      (error) => fail(error, () => (errors.textContent = error.message)),
      () => busy(false),
    );
  };
  function change(question, send, accept) {
    const device = selected;
    if (!device || !confirm(question)) return;
    return update.run(
      // The request scope retires the result when the device or session changes.
      () => send(device),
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
    busy(false);
  }
  return { select, close };
}
