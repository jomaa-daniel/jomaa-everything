import { $, element } from "../dom.js";
export class Credentials {
  #value;
  #url;
  constructor() {
    $("close-credential").onclick = () => this.close();
    $("credential-dialog").onclose = () => {
      if (!$("credential-dialog").open) this.close();
    };
    $("download-credential").onclick = () => this.download();
  }
  show({ device, token }) {
    this.#value = { id: device.id, token };
    $("credential-value").value = token;
    $("credential-dialog").showModal();
  }
  close() {
    this.#value = undefined;
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#url = undefined;
    $("credential-value").value = "";
    $("credential-dialog").close();
  }
  download() {
    if (!this.#value) return;
    if (this.#url) URL.revokeObjectURL(this.#url);
    const blob = new Blob([JSON.stringify(this.#value, null, 2) + "\n"], { type: "application/json" });
    this.#url = URL.createObjectURL(blob);
    const link = element("a");
    link.href = this.#url;
    link.download = this.#value.id + "-credential.json";
    link.click();
  }
}
