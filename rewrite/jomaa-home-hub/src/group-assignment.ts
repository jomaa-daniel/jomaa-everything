import { domain } from "./domain-settings.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseConfig, type Config } from "./config.js";
import type { NodeSummary } from "./matter/nodes.js";

import type { RoomEdit, DeviceEdit } from "./layout/protocol.js";

export enum MembershipEdit {
  Assign = "assign",
}
type Update =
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

/** Saves room membership with the onboarding script's config lock. */
export function assignMatterGroup(path: string, node: NodeSummary, groupId: string | null): Promise<Config> {
  return editLayout(path, {
    action: MembershipEdit.Assign,
    nodeId: node.nodeId,
    endpoints: node.lightEndpoints,
    name: node.label || node.product || `Matter device ${node.nodeId}`,
    groupIds: groupId === null ? [] : [groupId],
    targetIds: [],
  });
}

export function editLayout(path: string, operation: Update): Promise<Config> {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { executable, script, timeoutMs, maxBytes } = domain.layout;
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      [fileURLToPath(new URL("../" + script, import.meta.url)), path, root],
      { timeout: timeoutMs, maxBuffer: maxBytes },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || "group assignment failed"));
          return;
        }
        try {
          resolve(parseConfig(stdout));
        } catch (reason) {
          reject(reason instanceof Error ? reason : new Error(String(reason)));
        }
      },
    );
    child.stdin?.end(JSON.stringify(operation));
  });
}
