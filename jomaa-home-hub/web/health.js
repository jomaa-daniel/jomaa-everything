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
  let settings, reporter, timer;
  function fail(error, display) {
    if (accessDenied(error)) return denied();
    if (display) return display();
    notify(error.message || "Request failed");
  }
  async function choose(request, key) {
    if ((await refresh()) && request.isCurrent()) select(key);
  }
  const handlers = { gateway, scope, refresh, choose, fail, denied };
  const details = bindDetails(handlers),
    enrollment = bindEnrollment(handlers),
    history = bindHistory(handlers),
    discovery = bindDiscovery(handlers),
    captures = bindCaptures(handlers);

  function show(device) {
    if (reporter !== device?.reporterId) {
      reporter = device?.reporterId;
      enrollment.select(reporter);
      history.select(reporter, settings?.health.historyLimit);
      captures.select(reporter, settings?.i2c.liveRows);
    }
    details.show(device, settings?.groups ?? []);
    if (reporter) captures.open();
  }
  function reset() {
    clearTimeout(timer);
    scope.reset();
    settings = undefined;
    discovery.close();
    enrollment.close();
    show(null);
    $("add").hidden = true;
  }
  function schedule() {
    if (settings) timer = setTimeout(poll, settings.health.refreshSeconds * 1000);
  }
  function poll() {
    if ($("management").hidden || $("devices-panel").hidden || document.querySelector("dialog[open]"))
      return schedule();
    void load().catch(fail);
  }
  function refresh(parent) {
    clearTimeout(timer);
    return inventory.run(
      (signal) => gateway.inventory(parent ? AbortSignal.any([signal, parent]) : signal),
      (result) => {
        if (parent?.aborted) return;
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
        return true;
      },
      (error) => {
        if (parent?.aborted) return;
        if (accessDenied(error)) return denied();
        throw error;
      },
      schedule,
    );
  }
  async function load(force = false, signal) {
    if (!(await refresh(signal)) || signal?.aborted) return;
    await history.refresh(force);
    if (!signal?.aborted) captures.open();
  }
  return { load, reset, select: show, pause: captures.stop };
}
