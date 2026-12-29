import { configurationTag } from "/debug/pico-pins.js";
import { accessDenied } from "../../json-client.js";
import { simulateSharedDrawing } from "/debug/sharing.js";
export const devicesPath = "/api/devices";
const picos = "/api/picos";
const inventory = devicesPath + "/picos";
const device = (id) => devicesPath + "/" + encodeURIComponent(id);
const usb = (id) => picos + "/" + encodeURIComponent(id);
const configuration = (path) => path + "/configuration";
export class BoardGateway {
  constructor(client) {
    this.client = client;
  }
  async discover(signal) {
    const [wifi, wired] = await Promise.allSettled([
      this.client.request(inventory, { signal }),
      this.client.request(picos, { signal }),
    ]);
    if (wifi.status === "rejected") throw wifi.reason;
    if (wired.status === "fulfilled") return { catalog: wifi.value, ...wired.value, warning: "" };
    if (accessDenied(wired.reason)) throw wired.reason;
    return {
      catalog: wifi.value,
      targets: [],
      activeRunId: null,
      warning: "Wi-Fi devices loaded. USB discovery failed: " + wired.reason.message,
    };
  }
  async wifi(id, signal) {
    return (await this.client.request(configuration(device(id)), { signal })).configuration;
  }
  inspect(id, signal) {
    return this.client.request(usb(id) + "/state", { signal });
  }
  async queue({ id, configuration: current }, body, signal) {
    const reply = await this.client.request(configuration(device(id)), {
      method: "PUT",
      body,
      signal,
      ifMatch: configurationTag(current),
    });
    return reply.configuration;
  }
  configure(id, body, signal) {
    return this.client.request(configuration(usb(id)), { method: "PUT", body, signal });
  }
  capture(id, signal) {
    return this.client.request(device(id) + "/debug", { method: "POST", signal });
  }
  simulate(body, shared, signal) {
    if (shared) return simulateSharedDrawing(this.client, shared.id, body, signal);
    return this.client.request(inventory + "/simulate", { method: "POST", body, signal });
  }
}
