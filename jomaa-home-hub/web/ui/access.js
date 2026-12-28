import { HttpError } from "../json-client.js";
import { ScopeId, isScope } from "../../dist/access/protocol.js";

export function grantedScopes(values) {
  if (!Array.isArray(values) || !values.every(isScope)) throw new HttpError(403, "Invalid access scopes");
  return new Set(values);
}

export function permissions(session) {
  if (typeof session?.owner !== "boolean") throw new HttpError(403, "Invalid session owner");
  const { owner } = session;
  const granted = grantedScopes(session.scopes);
  return {
    owner,
    manage: owner || granted.has(ScopeId.Manage),
    health: owner || granted.has(ScopeId.Devices),
    shared: owner || granted.has(ScopeId.Pico),
    cameras: granted.has(ScopeId.Cameras),
  };
}

export { assignedByAccount } from "../../dist/access/protocol.js";
