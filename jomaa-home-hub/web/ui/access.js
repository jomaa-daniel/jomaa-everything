import { HttpError } from "../json-client.js";
import { ScopeId, isScope } from "../../dist/access/protocol.js";
export { assignedByAccount } from "../../dist/access/protocol.js";

export function grantedScopes(values) {
  if (!Array.isArray(values)) throw new HttpError(403, "Invalid access scopes");
  const grants = new Set(values);
  for (const scope of grants) if (!isScope(scope)) throw new HttpError(403, "Invalid access scopes");
  return grants;
}
export function permissions(session) {
  if (typeof session?.owner !== "boolean") throw new HttpError(403, "Invalid session owner");
  const { owner } = session;
  const scopes = grantedScopes(session.scopes);
  const managed = (scope) => owner || scopes.has(scope);
  return {
    owner,
    manage: managed(ScopeId.Manage),
    health: managed(ScopeId.Devices),
    shared: managed(ScopeId.Pico),
    cameras: scopes.has(ScopeId.Cameras),
  };
}
