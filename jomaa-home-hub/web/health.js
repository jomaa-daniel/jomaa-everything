import { accessDenied } from "./json-client.js";
import { $, notify } from "./ui/dom.js";
import { healthGateway } from "./ui/health/gateway.js";
import { bindHistory } from "./ui/health/history.js";
import { bindCaptures } from "./ui/health/captures.js";
import { bindDiscovery } from "./ui/health/discovery.js";
import { bindEnrollment } from "./ui/health/enrollment.js";
import { bindDetails } from "./ui/health/details.js";

export function createHealth(client, nodeURL, scope, { receive, select, denied }) {
  const gateway = healthGateway(client, nodeURL);
  const inventory = scope.operation();
  let timer, selected, settings, reading;
  function fail(error, display) {
    if (accessDenied(error)) return denied();
    if (display) return display();
    notify(error.message || "Request failed");
  }
  async function choose(request, key) {
    await refresh();
    if (request.isCurrent()) select(key);
  }
  const handlers = { gateway, scope, refresh, choose, fail, denied };
  const details = bindDetails(handlers),
    credentials = bindEnrollment(handlers),
    history = bindHistory(handlers);
  const discovery = bindDiscovery(handlers),
    captures = bindCaptures(handlers);

  function show(device) {
    const reporter = device?.reporterId;
    if (device?.key !== selected) {
      selected = device?.key;
      credentials.select(reporter);
      captures.select(reporter, settings?.i2c.liveRows);
      history.select(reporter, settings?.health.historyLimit);
    }
    details.show(device, settings?.groups ?? []);
    if (reporter) captures.open();
  }
  function reset() {
    scope.reset();
    clearInterval(timer);
    reading = settings = undefined;
    $("add").hidden = true;
    discovery.close();
    credentials.close();
    details.reset();
    show(null);
    captures.stop();
  }
  async function load(force = false, signal) {
    await refresh(signal);
    if (signal?.aborted) return;
    await history.refresh(force);
    if (!signal?.aborted) captures.open();
  }
  function refresh(signal) {
    reading = true;
    return inventory.run(
      (local) => gateway.inventory(signal ? AbortSignal.any([signal, local]) : local),
      (result) => {
        if (signal?.aborted) return;
        const previous = settings;
        settings = result;
        try {
          receive(result);
        } catch (error) {
          settings = previous;
          throw error;
        }
        discovery.configure(result.health);
        $("retention").textContent = `${result.retentionDays} days retained · ${result.health.refreshSeconds}s refresh`;
        $("add").hidden = false;
        clearInterval(timer);
        timer = setInterval(poll, result.health.refreshSeconds * 1000);
      },
      (error) => {
        if (signal?.aborted) return;
        if (accessDenied(error)) denied();
        throw error;
      },
      () => (reading = false),
    );
  }
  function poll() {
    if (reading || $("management").hidden || $("devices-panel").hidden || document.querySelector("dialog[open]"))
      return;
    void refresh()
      .then(() => history.refresh())
      .catch(fail);
  }
  return { reset, load, select: show, pause: captures.stop };
}
