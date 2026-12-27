import { runtime } from "./runtime-settings.js";
import { parseArgs } from "node:util";
import { catalog } from "./nodes.js";

const usage = `Usage: node dist/main.js [options]

  --node ID                 installation ID from the shared node catalog
  --config PATH             device and room layout
  --matter-storage DIR      Matter fabric and pairing data
  --bluetooth-adapter ID    HCI id of the adapter for Bluetooth pairing (default: off)
  --no-matter               run without the Matter controller (Govee-only homes, tests)`;

export interface CliOptions {
  node: string;
  config: string;
  matterStorage: string;
  /** HCI id of the Bluetooth adapter; null leaves Bluetooth off. */
  bluetoothAdapter: number | null;
  matter: boolean;
}

export function parseCli(argv: string[]): CliOptions | null {
  const { values } = parseArgs({
    args: argv,
    options: {
      node: { type: "string", default: catalog.defaultNode },
      config: { type: "string", default: runtime.layout },
      "matter-storage": { type: "string", default: runtime.fabric },
      "bluetooth-adapter": { type: "string" },
      "no-matter": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(usage);
    return null;
  }
  const adapter = values["bluetooth-adapter"] ?? "";
  if (adapter !== "" && !/^\d+$/.test(adapter)) {
    throw new Error(`--bluetooth-adapter must be an HCI id like 0, got ${JSON.stringify(adapter)}`);
  }
  return {
    node: values.node,
    config: values.config,
    matterStorage: values["matter-storage"],
    bluetoothAdapter: adapter === "" ? null : Number(adapter),
    matter: !values["no-matter"],
  };
}
