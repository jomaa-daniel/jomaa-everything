import { $, notify } from "../dom.js";
import { presentMatter, presentReporter, presentGovee } from "./facts.js";

export class Details {
  #gateway;
  #refresh;
  #fail;
  #edit;
  #selected;
  #dirty = false;
  #saving = false;
  #groups = [];
  constructor({ gateway, scope, refresh, fail }) {
    this.#gateway = gateway;
    this.#edit = scope.operation();
    this.#refresh = refresh;
    this.#fail = fail;
    $("matter-group").onchange = $("device-interval").oninput = () => {
      this.#dirty = true;
    };
    $("matter-group-form").onsubmit = (event) => {
      event.preventDefault();
      const choice = $("matter-group");
      if (choice.selectedOptions[0]?.disabled || !this.#selected?.lightEndpoints?.length) return;
      void this.#write((device) => this.#gateway.setGroup(device, choice.value || null), "Matter device group saved.");
    };
    $("edit-form").onsubmit = (event) => {
      event.preventDefault();
      if (!this.#selected?.reporterId) return;
      void this.#write(
        (device) => this.#gateway.setInterval(device.id, Number($("device-interval").value)),
        "Device saved.",
      );
    };
  }
  reset() {
    this.#edit.cancel();
    this.#saving = this.#dirty = false;
    this.#selected = undefined;
    this.#groups = [];
    $("edit-form").querySelector("button").disabled = false;
  }
  show(device, groups) {
    if (device?.key !== this.#selected?.key) this.reset();
    this.#selected = device;
    this.#groups = groups;
    $("detail").hidden = $("matter-detail").hidden = $("govee-detail").hidden = true;
    $("edit-form").querySelector("button").disabled = this.#saving;
    device?.profile.inspect(this, device);
  }
  reporter(device) {
    presentReporter(device, this.#dirty);
  }
  govee(device) {
    presentGovee(device);
  }
  matter(device) {
    presentMatter(device, this.#groups, this.#dirty, this.#saving);
  }
  async #write(save, message) {
    if (this.#saving || !this.#selected) return;
    const operation = this.#edit.begin();
    this.#saving = true;
    this.show(this.#selected, this.#groups);
    try {
      await save(this.#selected);
      if (!operation.isCurrent()) return;
      this.#dirty = false;
      await this.#refresh();
      if (operation.isCurrent()) notify(message, true);
    } catch (error) {
      if (operation.isCurrent()) this.#fail(error);
    } finally {
      if (operation.isCurrent()) {
        this.#saving = false;
        this.show(this.#selected, this.#groups);
      }
      operation.finish();
    }
  }
}
