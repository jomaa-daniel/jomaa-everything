import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { canFlash, PicoController, selectedFeatures } from "/manage/pico-controller.js";

import { $ } from "./ui/dom.js";
import { createPicoGateway } from "./ui/imaging/gateway.js";
import { ImagingView } from "./ui/imaging/view.js";
export class PicoPanel {
  #controller;

  constructor(denied) {
    let view;
    this.#controller = new PicoController({
      gateway: createPicoGateway(createJsonClient()),
      requests: new RequestScope(),
      schedule: (callback, milliseconds) => {
        const timer = setTimeout(callback, milliseconds);
        return () => clearTimeout(timer);
      },
      publish: (state, previous) => view.render(state, previous),
      denied,
    });
    view = new ImagingView(this.#controller, (id) => this.#open(id));
    for (const [id, event] of [
      ["pico-use-saved", "change"],
      ["pico-ssid", "input"],
      ["pico-radio", "change"],
    ]) {
      $(id).addEventListener(event, () => this.#readWifi());
    }
    $("pico-refresh").addEventListener("click", () => void this.#controller.refresh());
    $("pico-close").addEventListener("click", () => this.#close());
    $("pico-panel").addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      this.#close();
    });
    $("pico-retry").addEventListener("click", () => this.#open(this.#controller.state.panel?.target.id));
    $("pico-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const state = this.#controller.state;
      if (!canFlash(state)) return;
      const { target } = state.panel;
      const features = selectedFeatures(state.panel)
        .map((feature) => feature.label)
        .join(", ");
      if (
        !confirm(
          `Flash ${target.name} (${target.uniqueId || target.mode}) with ${features}? This erases every file on this Pico.`,
        )
      )
        return;
      this.#readWifi();
      const password = $("pico-password").value;
      $("pico-password").value = "";
      void this.#controller.flash(password);
    });
  }

  session(value) {
    this.#controller.session(value);
  }

  #open(id) {
    $("pico-password").value = "";
    void this.#controller.open(id);
  }

  #close() {
    const targetId = this.#controller.state.panel?.target.id;
    this.#controller.close();
    for (const button of $("pico-targets").querySelectorAll(".pico-target")) {
      if (button.dataset.targetId === targetId) button.focus();
    }
  }

  #readWifi() {
    this.#controller.setWifi({
      reuseWifi: $("pico-use-saved").checked,
      ssid: $("pico-ssid").value,
      transport: $("pico-radio").value,
    });
  }
}
