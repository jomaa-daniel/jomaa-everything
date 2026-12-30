import type { CliOptions } from "../cli.js";
import type { Log } from "../log.js";
import { MatterNotReadyError, type MatterNodes, type MatterAdmin } from "../matter/nodes.js";
/** What the hub needs from Matter, including shutting it down. */
type MatterService = MatterNodes & MatterAdmin & { stop(): Promise<void> };

/** Stands in for the controller when the hub runs with --no-matter. */
function unavailable(): Promise<never> {
  return Promise.reject(new MatterNotReadyError());
}
const noMatter: MatterService = {
  ready: false,
  node: () => null,
  nodes: () => [],
  discover: unavailable,
  register: unavailable,
  rename: unavailable,
  invoke: unavailable,
  commission: unavailable,
  setWiFiCredentials: unavailable,
  setThreadDataset: unavailable,
  removeNode: unavailable,
  stop: () => Promise.resolve(),
};

export async function startMatter(options: CliOptions, log: Log): Promise<MatterService> {
  if (!options.matter) {
    log.info("running without Matter (--no-matter)", {});
    return noMatter;
  }
  const settings = {
    storagePath: options.matterStorage,
    bluetoothAdapter: options.bluetoothAdapter,
    log: log.with({ component: "matter" }),
  };
  // Importing the controller initializes matter.js.
  const service = options.splitHosts
    ? new (await import("../production/matter/controller.js")).Matter(settings)
    : new (await import("../matter/controller.js")).Matter(settings);
  void service.run();
  return service;
}
