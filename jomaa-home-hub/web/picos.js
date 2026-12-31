import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { canFlash, PicoController, selectedFeatures } from "/manage/pico-controller.js";
import { $ } from "./ui/dom.js";
import { createPicoGateway } from "./ui/imaging/gateway.js";
import { ImagingView } from "./ui/imaging/view.js";

function bindFlash(controller, password) {
  const reuse = $("pico-use-saved"),
    radio = $("pico-radio"),
    ssid = $("pico-ssid");
  function sync() {
    controller.setWifi({ ssid: ssid.value, transport: radio.value, reuseWifi: reuse.checked });
  }
  ssid.oninput = reuse.onchange = radio.onchange = sync;
  $("pico-form").onsubmit = (event) => {
    event.preventDefault();
    sync();
    const { state } = controller;
    if (!canFlash(state)) return;
    const { name, uniqueId, mode } = state.panel.target;
    const features = selectedFeatures(state.panel)
      .map((item) => item.label)
      .join(", ");
    if (!confirm(`Flash ${name} (${uniqueId || mode}) with ${features}? This erases every file on this Pico.`)) return;
    const value = password.value;
    password.value = "";
    void controller.flash(value);
  };
}

export class PicoPanel {
  #controller;
  constructor(denied) {
    const password = $("pico-password");
    const controller = new PicoController({
      requests: new RequestScope(),
      gateway: createPicoGateway(createJsonClient()),
      denied,
      schedule(read, delay) {
        const timer = setTimeout(read, delay);
        return () => clearTimeout(timer);
      },
      publish: (state, before) => view.render(state, before),
    });
    this.#controller = controller;
    function inspect(id) {
      password.value = "";
      void controller.open(id);
    }
    const view = new ImagingView(controller, inspect);
    function close() {
      const board = controller.state.panel?.target;
      controller.close();
      if (board) view.focus(board);
    }
    $("pico-panel").onkeydown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    $("pico-close").onclick = close;
    $("pico-retry").onclick = () => inspect(controller.state.panel?.target.id);
    $("pico-refresh").onclick = () => controller.refresh();
    bindFlash(controller, password);
  }
  session(signedIn) {
    this.#controller.session(signedIn);
  }
}
