import { apiChecks } from "./hub.ts";
import { hostChecks } from "./hosts.ts";
import type { Inventory } from "./inventory.ts";
import { executeAll, type Probe } from "./probe.ts";
import { worst, type Report } from "./report.ts";

export { parseInventory, type Health, type Inventory, type Node, type Route } from "./inventory.ts";
export { Status, type Report, type Result } from "./report.ts";
export type { Probe } from "./probe.ts";

export async function runChecks(probe: Probe, inventory: Inventory): Promise<Report> {
  const checkedAt = probe.now();
  const [hosts, api] = await Promise.all([
    executeAll(hostChecks(probe, inventory), probe.now),
    apiChecks(probe, inventory),
  ]);
  const results = [...hosts, ...api];
  return { checkedAt, status: worst(results), results };
}
