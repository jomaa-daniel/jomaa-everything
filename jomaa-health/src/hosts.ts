import config from "../config.json" with { type: "json" };
import { Service, type Health, type Inventory, type Node, type Route } from "./inventory.ts";
import { CheckError, check, expectStatus, readJSON, type Check, type Probe } from "./probe.ts";
import { Status } from "./report.ts";

/** The hub's answer to an unauthenticated API request. */
const signInRefusal = "sign in first";
/** Where the hub's whole-host route redirects its root. */
const inventoryPath = "/manage";
/** The deployment receiver's path, WEBHOOK_PATH in jomaa-deploy/settings.py. */
const receiverPath = "/deploy";

/** Requests a health path and requires HTTP 200 JSON containing every expected field. */
async function healthAnswer(probe: Probe, url: string, health: Health, signal: AbortSignal): Promise<string> {
  const res = await probe.fetch(url, { signal });
  expectStatus(res, 200);
  const body = await readJSON(res, "health");
  const expected = Object.entries(health.json);
  for (const [field, value] of expected) {
    if (body[field] !== value)
      throw new CheckError(`${field} is ${JSON.stringify(body[field])}, expected ${JSON.stringify(value)}`);
  }
  return expected.map(([field, value]) => `${field}: ${JSON.stringify(value)}`).join(", ");
}

/** A GET probe through a jomaa.org route must reach the hub: a page, a redirect, or the hub's sign-in refusal. */
async function hubRoute(probe: Probe, url: string, signal: AbortSignal): Promise<string> {
  const res = await probe.fetch(url, { redirect: "manual", signal });
  if (res.status === 200 || res.status === 302) {
    await res.body?.cancel();
    const type = res.headers.get("content-type");
    return res.status === 302
      ? `redirects to ${new URL(res.headers.get("location") ?? "", url).pathname}`
      : `HTTP 200 ${type ?? ""}`.trim();
  }
  if (res.status === 401) {
    const body = await readJSON(res, "refusal");
    if (body["error"] !== signInRefusal) throw new CheckError(`HTTP 401 without the hub's sign-in refusal`);
    return "reaches the hub API (sign-in required)";
  }
  await res.body?.cancel();
  throw new CheckError(`HTTP ${res.status}: not answered by the hub`);
}

function healthCheck(probe: Probe, host: string, name: string, health: Health) {
  const url = `https://${host}${new URL(health.url).pathname}`;
  return check(host, name, url, (signal) => healthAnswer(probe, url, health, signal));
}

function nodeCheck(probe: Probe, node: Node) {
  const name = `${node.name} node`;
  if (node.health) return healthCheck(probe, node.hostname, name, node.health);
  return check(node.hostname, name, `https://${node.hostname}`, () => {
    throw new CheckError("the node publishes no public health route", Status.Degraded);
  });
}

function staticSite(probe: Probe, site: string) {
  const url = `https://${site}/`;
  return check(site, "Static site", url, async (signal) => {
    const res = await probe.fetch(url, { signal });
    expectStatus(res, 200);
    const html = await res.text();
    if (!res.headers.get("content-type")?.startsWith("text/html") || !/<html/i.test(html)) {
      throw new CheckError("index is not an HTML page");
    }
    return `${html.length} bytes of HTML`;
  });
}

function hubPage(probe: Probe, host: string) {
  const url = `https://${host}/`;
  return check(host, "Device inventory page", url, async (signal) => {
    const res = await probe.fetch(url, { redirect: "manual", signal });
    await res.body?.cancel();
    expectStatus(res, 302);
    const location = new URL(res.headers.get("location") ?? "", url).pathname;
    if (location !== inventoryPath) throw new CheckError(`redirects to ${location}, expected ${inventoryPath}`);
    return `redirects to ${inventoryPath}`;
  });
}

function receiver(probe: Probe, host: string) {
  const url = `https://${host}${receiverPath}`;
  return check(host, "Deployment receiver", url, async (signal) => {
    const res = await probe.fetch(url, { method: "POST", signal });
    expectStatus(res, 403);
    const body = await readJSON(res, "receiver");
    if (body["error"] !== "unauthorized") throw new CheckError("unexpected receiver answer");
    return "rejects unsigned deployments";
  });
}

function tunnel(probe: Probe, host: string) {
  const url = `https://${host}`;
  return check(host, "SSH through the tunnel", url, async (signal) => {
    const banner = await probe.sshBanner(url, signal);
    if (!banner.startsWith("SSH-2.0-")) throw new CheckError(`unexpected greeting: ${banner.slice(0, 40)}`);
    return banner.trim();
  });
}

function routeChecks(probe: Probe, inventory: Inventory, route: Route): Check[] {
  const { hostname, service, probes } = route;
  if (probes !== null) {
    return probes.map((path) => {
      const url = `https://${hostname}${path}`;
      return check(hostname, path, url, (signal) => hubRoute(probe, url, signal));
    });
  }
  const health = inventory.services.get(service);
  const plan = health ? [healthCheck(probe, hostname, `${service} health`, health)] : [];
  if (service === Service.Hub) {
    plan.push(hubPage(probe, hostname));
    if (inventory.webhook === hostname) plan.push(receiver(probe, hostname));
  }
  if (service === Service.Tunnel) plan.push(tunnel(probe, hostname));
  return plan;
}

export function hostChecks(probe: Probe, inventory: Inventory): Check[] {
  return [
    ...inventory.routes.flatMap((route) => routeChecks(probe, inventory, route)),
    ...inventory.nodes.map((node) => nodeCheck(probe, node)),
    ...config.staticSites.map((host) => staticSite(probe, host)),
  ];
}
