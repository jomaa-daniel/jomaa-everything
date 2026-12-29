import { accountTag } from "../../../dist/access/protocol.js";
const invitations = "/api/invites";
const accounts = "/api/accounts";
const invitePath = (entry) => invitations + "/" + encodeURIComponent(entry.invite.id);
function accountWrite({ account }, path, options) {
  return (send) => {
    if (!Number.isSafeInteger(account.createdAt) || account.createdAt < 0) throw new Error("Invalid account identity");
    return send(accounts + "/" + encodeURIComponent(account.username) + path, {
      ...options,
      ifMatch: accountTag(account),
    });
  };
}

export const directoryApi = {
  read: (send) => send(accounts),
  inspect: (entry) => (send) => send(invitePath(entry)),
  create: (send) => send(invitations, { method: "POST", body: { grants: [] } }),
  revoke: (entry) => (send) => send(invitePath(entry), { method: "DELETE" }),
  remove: (entry) => accountWrite(entry, "", { method: "DELETE" }),
  expire: (entry, expiresAt) => (send) => send(invitePath(entry), { method: "PATCH", body: { expiresAt } }),
  grantInvite: (entry, grants) => (send) => send(invitePath(entry) + "/grants", { method: "PUT", body: { grants } }),
  grantAccount: (entry, grants) => accountWrite(entry, "/grants", { method: "PUT", body: { grants } }),
};
