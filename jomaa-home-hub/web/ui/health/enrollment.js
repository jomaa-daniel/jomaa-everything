import { $ } from "../dom.js";
import { Credentials } from "./credentials.js";
import { deviceSources } from "../devices/actions.js";

export function bindEnrollment({ gateway, scope, refresh, choose, fail }) {
  const enrollment = scope.operation(),
    change = scope.operation();
  const credentials = new Credentials();
  const form = $("enroll-form"),
    dialog = $("enroll-dialog"),
    error = $("enroll-error"),
    cancel = $("cancel-enroll");
  let reporter;
  function busy(value) {
    for (const field of form.elements) field.disabled = value;
  }
  $("manual-enroll").onclick = () => {
    if (cancel.disabled) return;
    $("discover-dialog").close();
    error.textContent = "";
    dialog.showModal();
  };
  dialog.oncancel = (event) => {
    if (cancel.disabled) event.preventDefault();
  };
  cancel.onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!dialog.open || cancel.disabled) return;
    const details = {
      id: $("enroll-id").value,
      name: $("enroll-name").value,
      intervalSeconds: Number($("enroll-interval").value),
    };
    busy(true);
    void enrollment.run(
      (signal) => gateway.enroll(details, signal),
      (result, request) => {
        form.reset();
        dialog.close();
        credentials.show(result);
        return choose(request, deviceSources.health.key(result.device.id));
      },
      (reason) => fail(reason, () => (error.textContent = reason.message)),
      () => busy(false),
    );
  };
  function confirmChange(question, send, accept) {
    return () => {
      const id = reporter;
      if (!id || !confirm(question)) return;
      return change.run(
        () => send(id),
        (result) => {
          accept?.(result);
          return refresh();
        },
        fail,
      );
    };
  }
  $("rotate").onclick = confirmChange(
    "Replace this credential? The device will need to be provisioned again.",
    gateway.rotate,
    (result) => credentials.show(result),
  );
  $("revoke").onclick = confirmChange(
    "Revoke this device's access? It will stop reporting health. History will be kept.",
    gateway.revoke,
  );
  function select(id) {
    if (id !== reporter) change.cancel();
    reporter = id;
  }
  return {
    select,
    close() {
      select(undefined);
      enrollment.cancel();
      credentials.close();
      form.reset();
      dialog.close();
      busy(false);
    },
  };
}
