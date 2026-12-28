const invitations = "/api/invites";
const accounts = "/api/accounts";
const invitePath = (entry) => invitations + "/" + encodeURIComponent(entry.invite.id);
const accountPath = (entry) => accounts + "/" + encodeURIComponent(entry.account.username);

export const directoryApi = {
  read: (send) => send(accounts),
  inspect: (entry) => (send) => send(invitePath(entry)),
  create: (send) => send(invitations, { method: "POST", body: { grants: [] } }),
  revoke: (entry) => (send) => send(invitePath(entry), { method: "DELETE" }),
  remove: (entry) => (send) => send(accountPath(entry), { method: "DELETE" }),
  expire: (entry, expiresAt) => (send) => send(invitePath(entry), { method: "PATCH", body: { expiresAt } }),
  grantInvite: (entry, grants) => (send) => send(invitePath(entry) + "/grants", { method: "PUT", body: { grants } }),
  grantAccount: (entry, grants) => (send) => send(accountPath(entry) + "/grants", { method: "PUT", body: { grants } }),
};
