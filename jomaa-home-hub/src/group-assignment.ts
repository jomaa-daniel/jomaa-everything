import { domain } from "./domain-settings.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseConfig, type Config } from "./config.js";

import type { RoomEdit, DeviceEdit } from "./layout/protocol.js";

export enum MembershipEdit {
  Assign = "assign",
}
export type Update =
  | { action: RoomEdit.Create; name: string }
  | { action: RoomEdit.Rename; id: string | null; name: string }
  | { action: RoomEdit.Delete; id: string | null }
  | { action: DeviceEdit.Rename; id: string; name: string }
  | {
      action: MembershipEdit.Assign;
      nodeId: number | null;
      endpoints: number[];
      name: string;
      groupIds: string[];
      targetIds: string[];
    };

export async function editLayout(path: string, operation: Update): Promise<Config> {
  const { executable, script, timeoutMs: timeout, maxBytes: maxBuffer } = domain.layout;
  const base = new URL("../", import.meta.url);
  const args = [fileURLToPath(new URL(script, base)), path, fileURLToPath(base)];
  const payload = JSON.stringify(operation);
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, args, { timeout, maxBuffer }, (error, output, failure) => {
      if (error) reject(new Error(failure.trim() || "group assignment failed"));
      else resolve(output);
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(payload);
  });
  return parseConfig(stdout);
}
