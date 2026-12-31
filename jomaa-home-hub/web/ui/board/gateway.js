import { createPicoGateway, picoTarget } from "../imaging/gateway.js";
import { configurationTag } from "/debug/pico-pins.js";
import { accessDenied } from "../../json-client.js";
import { simulateSharedDrawing } from "/debug/sharing.js";
export const devicesPath = "/api/devices";

const inventory = devicesPath + "/picos";
const device = (id) => devicesPath + "/" + encodeURIComponent(id);

const configuration = (path) => path + "/configuration";
export class BoardGateway {
  constructor(client) {
    this.client = client;
    this.usb = createPicoGateway(client);
  }
  async discover(signal) {
    const wired = this.usb.inventory(signal).catch((error) => {
      if (accessDenied(error)) throw error;
      return {
        targets: [],
        activeRunId: null,
        warning: "Wi-Fi devices loaded. USB discovery failed: " + error.message,
      };
    });
    const [catalog, usb] = await Promise.all([this.client.get(inventory, signal), wired]);
    return { catalog, warning: "", ...usb };
  }
  async wifi(id, signal) {
    return (await this.client.get(configuration(device(id)), signal)).configuration;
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
    return this.client.request(configuration(picoTarget(id)), { method: "PUT", body, signal });
  }
  capture(id, signal) {
    return this.client.post(device(id) + "/debug", undefined, signal);
  }
  simulate(body, shared, signal) {
    if (shared) return simulateSharedDrawing(this.client, shared.id, body, signal);
    return this.client.post(inventory + "/simulate", body, signal);
  }
}
