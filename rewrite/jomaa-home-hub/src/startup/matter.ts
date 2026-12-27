import type { CliOptions } from "../cli.js";
import type { Log } from "../log.js";
import { MatterNotReadyError, type MatterNodes, type MatterAdmin } from "../matter/nodes.js";
/** What the hub needs from Matter, including shutting it down. */
type MatterService = MatterNodes & MatterAdmin & { stop(): Promise<void> };

/** Stands in for the controller when the hub runs with --no-matter. */
const noMatter: MatterService = {
  ready: false,
  node: () => null,
  nodes: () => [],
  discover: () => Promise.reject(new MatterNotReadyError()),
  register: () => Promise.reject(new MatterNotReadyError()),
  rename: () => Promise.reject(new MatterNotReadyError()),
  invoke: () => Promise.reject(new MatterNotReadyError()),
  commission: () => Promise.reject(new MatterNotReadyError()),
  setWiFiCredentials: () => Promise.reject(new MatterNotReadyError()),
  setThreadDataset: () => Promise.reject(new MatterNotReadyError()),
  removeNode: () => Promise.reject(new MatterNotReadyError()),
  stop: () => Promise.resolve(),
};

export async function startMatter(cliOptions: CliOptions, log: Log): Promise<MatterService> {
  if (!cliOptions.matter) {
    log.info("running without Matter (--no-matter)", {});
    return noMatter;
  }
  // Loaded only when wanted: matter.js sets up its runtime as soon as it loads.
  const { Matter } = await import("../matter/controller.js");
  const controller = new Matter({
    storagePath: cliOptions.matterStorage,
    bluetoothAdapter: cliOptions.bluetoothAdapter,
    log: log.with({ component: "matter" }),
  });
  // The API answers while the controller starts; Matter calls get a 503 until it's ready.
  void controller.run();
  return controller;
}
