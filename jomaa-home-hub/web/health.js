import { $, notify } from "./ui/dom.js";
import { healthGateway } from "./ui/health/gateway.js";
import { History } from "./ui/health/history.js";
import { Captures } from "./ui/health/captures.js";
import { Discovery } from "./ui/health/discovery.js";
import { Enrollment } from "./ui/health/enrollment.js";
import { Details } from "./ui/health/details.js";

export class Health {
  #gateway;
  #scope;
  #inventory;
  #reading;
  #settings;
  #selected;
  #receive;
  #fail;
  #timer;
  #details;
  #credentials;
  #history;
  #discovery;
  #captures;
  constructor(client, nodeURL, scope, { receive, select, denied }) {
    this.#scope = scope;
    this.#gateway = healthGateway(client, nodeURL);
    this.#inventory = scope.operation();
    this.#receive = receive;
    this.#fail = (error) => {
      if (error.status === 401 || error.status === 403) denied();
      else notify(error.message || "Request failed");
    };
    const handlers = {
      gateway: this.#gateway,
      scope,
      fail: this.#fail,
      denied,
      select,
      refresh: () => this.#refresh(),
    };
    this.#details = new Details(handlers);
    this.#credentials = new Enrollment(handlers);
    this.#history = new History(handlers);
    this.#discovery = new Discovery(handlers);
    this.#captures = new Captures(handlers);
  }
  reset() {
    this.#scope.reset();
    clearInterval(this.#timer);
    this.#timer = this.#reading = this.#settings = undefined;
    $("add").hidden = true;
    this.#discovery.close();
    this.#credentials.close();
    this.#details.reset();
    this.select(null);
    this.#captures.stop();
  }
  pause() {
    this.#captures.stop();
  }
  select(device) {
    const changed = device?.key !== this.#selected;
    this.#selected = device?.key;
    const reporter = device?.reporterId;
    if (changed) {
      this.#credentials.select(reporter);
      this.#captures.select(reporter, this.#settings?.i2c.liveRows);
      this.#history.select(reporter, this.#settings?.health.historyLimit);
    }
    this.#details.show(device, this.#settings?.groups ?? []);
    if (reporter) this.#captures.open();
  }
  async load(force = false, signal) {
    await this.#refresh(signal);
    if (signal?.aborted) return;
    await this.#history.refresh(force);
    if (!signal?.aborted) this.#captures.open();
  }
  async #refresh(signal) {
    const operation = this.#inventory.begin();
    this.#reading = operation;
    const pending = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
    try {
      const result = await this.#gateway.inventory(pending);
      if (!operation.isCurrent() || pending.aborted) return;
      this.#settings = result;
      this.#discovery.configure(result.health);
      $("retention").textContent = `${result.retentionDays} days retained · ${result.health.refreshSeconds}s refresh`;
      $("add").hidden = false;
      clearInterval(this.#timer);
      this.#timer = setInterval(() => this.#poll(), result.health.refreshSeconds * 1000);
      this.#receive(result);
    } catch (error) {
      if (!operation.isCurrent() || pending.aborted) return;
      if (error.status === 401 || error.status === 403) this.#fail(error);
      throw error;
    } finally {
      if (this.#reading === operation) this.#reading = undefined;
      operation.finish();
    }
  }
  async #poll() {
    if (this.#reading || $("management").hidden || $("devices-panel").hidden || document.querySelector("dialog[open]"))
      return;
    try {
      await this.#refresh();
      await this.#history.refresh();
    } catch (error) {
      this.#fail(error);
    }
  }
}
