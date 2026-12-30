import { runtime } from "./runtime-settings.js";
import { parseArgs } from "node:util";
import { catalog } from "./nodes.js";

const usage = `Usage: node dist/main.js [options]

  --node ID                 installation ID from the shared node catalog
  --config PATH             device and room layout
  --matter-storage DIR      Matter fabric and pairing data
  --bluetooth-adapter ID    HCI id of the adapter for Bluetooth pairing (default: off)
  --split-hosts             serve the preview only on its configured hostname
  --no-matter               run without the Matter controller (Govee-only homes, tests)`;

export interface CliOptions {
  node: string;
  config: string;
  matterStorage: string;
  /** HCI id of the Bluetooth adapter; null leaves Bluetooth off. */
  bluetoothAdapter: number | null;
  matter: boolean;
  splitHosts: boolean;
}

const options = {
  node: { type: "string" },
  config: { type: "string" },
  "matter-storage": { type: "string" },
  "bluetooth-adapter": { type: "string" },
  "split-hosts": { type: "boolean" },
  "no-matter": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function adapter(input: string | undefined) {
  if (!input) return null;
  if (!/^\d+$/.test(input))
    throw new Error(`--bluetooth-adapter must be an HCI id like 0, got ${JSON.stringify(input)}`);
  return Number(input);
}

export function parseCli(argv: string[]): CliOptions | null {
  const { values } = parseArgs({ args: argv, options, strict: true });
  if (values.help) {
    console.log(usage);
    return null;
  }
  return {
    node: values.node ?? catalog.defaultNode,
    config: values.config ?? runtime.layout,
    matterStorage: values["matter-storage"] ?? runtime.fabric,
    bluetoothAdapter: adapter(values["bluetooth-adapter"]),
    splitHosts: values["split-hosts"] ?? false,
    matter: !values["no-matter"],
  };
}
