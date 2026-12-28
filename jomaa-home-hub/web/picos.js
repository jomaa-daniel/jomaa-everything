import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { canFlash, PicoController, selectedFeatures } from "/manage/pico-controller.js";
import { $ } from "./ui/dom.js";
import { createPicoGateway } from "./ui/imaging/gateway.js";
import { ImagingView } from "./ui/imaging/view.js";

function schedule(run, delay) {
  const pending = setTimeout(run, delay);
  return () => clearTimeout(pending);
}
function confirmErase(panel) {
  const { target } = panel;
  const choices = selectedFeatures(panel)
    .map((feature) => feature.label)
    .join(", ");
  const board = target.name + " (" + (target.uniqueId || target.mode) + ")";
  return confirm("Flash " + board + " with " + choices + "? This erases every file on this Pico.");
}

export class PicoPanel {
  #controller;
  #view;
  constructor(denied) {
    const controller = (this.#controller = new PicoController({
      gateway: createPicoGateway(createJsonClient()),
      requests: new RequestScope(),
      denied,
      schedule,
      publish: (next, previous) => this.#view.render(next, previous),
    }));
    this.#view = new ImagingView(controller, (id) => this.#inspect(id));
    const wifi = () =>
      controller.setWifi({
        reuseWifi: $("pico-use-saved").checked,
        transport: $("pico-radio").value,
        ssid: $("pico-ssid").value,
      });
    $("pico-use-saved").onchange = wifi;
    $("pico-ssid").oninput = wifi;
    $("pico-radio").onchange = wifi;
    const close = () => {
      const { target } = controller.state.panel ?? {};
      controller.close();
      if (target) this.#view.focus(target);
    };
    $("pico-close").onclick = close;
    $("pico-panel").onkeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    $("pico-refresh").onclick = () => controller.refresh();
    $("pico-retry").onclick = () => this.#inspect(controller.state.panel?.target.id);
    $("pico-form").onsubmit = (event) => {
      event.preventDefault();
      const state = controller.state;
      if (!canFlash(state) || !confirmErase(state.panel)) return;
      wifi();
      const field = $("pico-password");
      const secret = field.value;
      field.value = "";
      void controller.flash(secret);
    };
  }
  session(signedIn) {
    this.#controller.session(signedIn);
  }
  #inspect(id) {
    $("pico-password").value = "";
    void this.#controller.open(id);
  }
}
