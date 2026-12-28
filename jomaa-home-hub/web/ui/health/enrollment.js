import { $ } from "../dom.js";
import { Credentials } from "./credentials.js";
import { deviceSources } from "../devices/actions.js";

export class Enrollment {
  #credential = new Credentials();
  #issue;
  #update;
  #gateway;
  #refresh;
  #select;
  #fail;
  #selected;
  constructor({ gateway, refresh, select, scope, fail }) {
    this.#gateway = gateway;
    this.#issue = scope.operation();
    this.#update = scope.operation();
    this.#refresh = refresh;
    this.#select = select;
    this.#fail = fail;
    const dialog = $("enroll-dialog");
    const errors = $("enroll-error");
    $("manual-enroll").onclick = () => {
      $("discover-dialog").close();
      errors.replaceChildren();
      dialog.showModal();
    };
    $("cancel-enroll").onclick = () => dialog.close();
    $("enroll-form").onsubmit = (event) => {
      event.preventDefault();
      void this.#enroll(event.submitter);
    };
    $("rotate").onclick = () => {
      if (this.#selected && confirm("Replace this credential? The device will need to be provisioned again."))
        void this.#change(true);
    };
    $("revoke").onclick = () => {
      if (
        this.#selected &&
        confirm("Revoke this device's access? It will stop reporting health. History will be kept.")
      )
        void this.#change(false);
    };
  }
  select(id) {
    if (id !== this.#selected) this.#update.cancel();
    this.#selected = id;
  }
  close() {
    this.select(undefined);
    this.#issue.cancel();
    this.#credential.close();
    $("enroll-dialog").close();
    $("enroll-form").reset();
    $("enroll-form").querySelector("button:not([type=button])").disabled = false;
  }
  async #enroll(button) {
    const request = this.#issue.begin();
    button.disabled = true;
    try {
      const result = await this.#gateway.enroll({
        id: $("enroll-id").value,
        name: $("enroll-name").value,
        intervalSeconds: Number($("enroll-interval").value),
      });
      if (!request.isCurrent()) return;
      $("enroll-dialog").close();
      $("enroll-form").reset();
      this.#credential.show(result);
      await this.#refresh();
      if (request.isCurrent()) this.#select(deviceSources.health.key(result.device.id));
    } catch (error) {
      if (!request.isCurrent()) return;
      if (error.status === 401 || error.status === 403) this.#fail(error);
      else $("enroll-error").textContent = error.message;
    } finally {
      if (request.isCurrent()) button.disabled = false;
      request.finish();
    }
  }
  async #change(replace) {
    const request = this.#update.begin();
    try {
      const result = replace ? await this.#gateway.rotate(this.#selected) : await this.#gateway.revoke(this.#selected);
      if (!request.isCurrent()) return;
      if (replace) this.#credential.show(result);
      await this.#refresh();
    } catch (error) {
      if (request.isCurrent()) this.#fail(error);
    } finally {
      request.finish();
    }
  }
}
