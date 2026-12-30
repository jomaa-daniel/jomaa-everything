import type { NodeSummary } from "./matter/nodes.js";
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

export function nodeLayout(node: NodeSummary) {
  return {
    name: node.label || node.product || "Matter device " + String(node.nodeId),
    nodeId: node.nodeId,
    endpoints: node.lightEndpoints,
    targetIds: [],
  };
}

export function assignMatterGroup(path: string, node: NodeSummary, groupId: string | null) {
  const groupIds = groupId === null ? [] : [groupId];
  return editLayout(path, { ...nodeLayout(node), groupIds, action: MembershipEdit.Assign });
}

export async function editLayout(path: string, operation: Update): Promise<Config> {
  const { executable, script, timeoutMs, maxBytes } = domain.layout;
  const directory = new URL("../", import.meta.url);
  const editor = fileURLToPath(new URL(script, directory));
  const written = await new Promise<string>((resolve, reject) => {
    const worker = execFile(
      executable,
      [editor, path, fileURLToPath(directory)],
      { timeout: timeoutMs, maxBuffer: maxBytes },
      (error, data, details) => {
        if (!error) resolve(data);
        else reject(new Error(details.trim() || "group assignment failed"));
      },
    );
    worker.stdin?.once("error", reject);
    worker.stdin?.end(JSON.stringify(operation));
  });
  return parseConfig(written);
}
