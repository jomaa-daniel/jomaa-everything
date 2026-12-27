import { $, element } from "../dom.js";
import { stamp } from "./facts.js";

export class History {
  #read;
  #gateway;
  #fail;
  #loaded = false;
  #loading = false;
  #older = false;
  #cursor = null;
  #id;
  #limit;
  constructor({ gateway, scope, fail }) {
    this.#gateway = gateway;
    this.#read = scope.operation();
    this.#fail = fail;
    $("more").onclick = () => this.load(true);
    $("health-logs").ontoggle = () => {
      if (!this.#loaded && !this.#loading) void this.load();
    };
  }
  select(id, limit) {
    this.#read.cancel();
    this.#id = id;
    this.#limit = limit;
    this.#loaded = this.#loading = this.#older = false;
    this.#cursor = null;
    $("health-logs").open = false;
    $("logs-loading").hidden = $("no-logs").hidden = $("more").hidden = true;
    $("log-rows").replaceChildren();
  }
  refresh(force = false) {
    if (!force && (this.#older || this.#loading)) return;
    return this.load();
  }
  async load(append = false) {
    if (!this.#id || !$("health-logs").open || (append && (this.#cursor === null || this.#loading))) return;
    const read = this.#read.begin();
    this.#loading = true;
    $("logs-loading").hidden = this.#loaded;
    $("more").disabled = true;
    try {
      const result = await this.#gateway.history(this.#id, this.#limit, append ? this.#cursor : null, read.signal);
      if (!read.isCurrent()) return;
      this.#loaded = true;
      this.#older = append;
      if (!append) $("log-rows").replaceChildren();
      for (const { heartbeat, receivedAt } of result.logs) {
        const row = element("tr");
        const status = element("td");
        status.append(element("span", heartbeat.status, "status " + heartbeat.status));
        row.append(
          element("td", stamp(receivedAt)),
          status,
          element("td", Math.round(heartbeat.freeHeapBytes / 1024) + " KB"),
          element("td", heartbeat.message || "—"),
        );
        $("log-rows").append(row);
      }
      this.#cursor = result.nextCursor;
      $("more").hidden = this.#cursor === null;
      $("no-logs").hidden = $("log-rows").children.length > 0;
    } catch (error) {
      if (read.isCurrent()) this.#fail(error);
    } finally {
      if (read.isCurrent()) {
        this.#loading = false;
        $("logs-loading").hidden = true;
        $("more").disabled = false;
      }
      read.finish();
    }
  }
}
