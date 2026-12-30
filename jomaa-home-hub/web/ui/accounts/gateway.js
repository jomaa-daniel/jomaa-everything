import { accountTag } from "../../../dist/access/protocol.js";
const invitations = "/api/invites",
  accounts = "/api/accounts";
const invitePath = ({ invite }) => invitations + "/" + encodeURIComponent(invite.id);
const remove = { method: "DELETE" };
const update = (grants) => ({ method: "PUT", body: { grants } });
function accountWrite({ account }, suffix, options) {
  return (send) => {
    const { username, createdAt } = account;
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new Error("Invalid account identity");
    return send(accounts + "/" + encodeURIComponent(username) + suffix, { ...options, ifMatch: accountTag(account) });
  };
}
function invitation(entry, options, suffix = "") {
  const path = invitePath(entry) + suffix;
  return (send) => send(path, options);
}
export const directoryApi = {
  read: (send) => send(accounts),
  inspect: (entry) => invitation(entry),
  create: (send) => send(invitations, { method: "POST", body: { grants: [] } }),
  revoke: (entry) => invitation(entry, remove),
  remove: (entry) => accountWrite(entry, "", remove),
  expire: (entry, expiresAt) => invitation(entry, { method: "PATCH", body: { expiresAt } }),
  grantInvite: (entry, grants) => invitation(entry, update(grants), "/grants"),
  grantAccount: (entry, grants) => accountWrite(entry, "/grants", update(grants)),
};
