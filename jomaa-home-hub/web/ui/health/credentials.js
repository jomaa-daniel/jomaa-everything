import { $, element } from "../dom.js";

export class Credentials {
  #dialog = $("credential-dialog");
  #field = $("credential-value");
  #link = element("a");
  constructor() {
    $("close-credential").onclick = () => this.close();
    $("download-credential").onclick = () => this.download();
    this.#dialog.onclose = () => {
      if (!this.#dialog.open) this.#clear();
    };
  }
  #clear() {
    this.#field.value = "";
    if (this.#link.hasAttribute("href")) URL.revokeObjectURL(this.#link.href);
    this.#link.removeAttribute("href");
  }
  show({ device, token }) {
    this.#clear();
    this.#field.value = token;
    const payload = JSON.stringify({ id: device.id, token }, null, 2) + "\n";
    this.#link.href = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
    this.#link.download = device.id + "-credential.json";
    this.#dialog.showModal();
  }
  close() {
    this.#clear();
    this.#dialog.close();
  }
  download() {
    if (this.#dialog.open && this.#link.hasAttribute("href")) this.#link.click();
  }
}
