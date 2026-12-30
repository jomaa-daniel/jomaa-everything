import { $, element, notify, when, action, group } from "../dom.js";
import { accessChart, localDateTime } from "./activity.js";
import { bindGrants } from "./grants.js";

async function pending(button, work) {
  button.disabled = true;
  try {
    await work();
  } finally {
    button.disabled = false;
  }
}

function directoryRow(entry, controller) {
  const { invite, account } = entry;
  const open = () => controller.select(entry);
  const inspect = action(
    "Inspect",
    invite ? "Inspect link " + invite.id : "Inspect account " + account.username,
    "",
    open,
  );
  inspect.setAttribute("aria-controls", "details");
  const controls = group("div", "row-actions", inspect);
  function command(text, label, send) {
    controls.append(action(text, label, "danger", (event) => pending(event.currentTarget, send)));
  }
  if (entry.canChangeInvitation) command("Revoke", "Revoke link " + invite.id, () => controller.revoke(entry));
  if (account)
    command("Delete account", "Delete account " + account.username, () => {
      if (confirm(`Delete ${account.username}? They are signed out everywhere.`)) return controller.remove(entry);
    });
  const row = group(
    "tr",
    "",
    element("td", invite?.id ?? "—", "link-id"),
    element("td", account?.username ?? invite?.account?.username ?? "Not created", "username"),
    element("td", entry.status, "state"),
    element("td", when(entry.createdAt), "created-at"),
    element("td", invite ? when(invite.expiresAt) : "—", "expires-at"),
    group("td", "commands", controls),
  );
  row.dataset.focusKey = row.dataset.key = entry.hash;
  if (invite) row.dataset.inviteId = invite.id;
  if (account) row.dataset.account = account.username;
  row.onclick = (event) => {
    if (!event.target.closest("button")) open();
  };
  return { row, inspect };
}

function showActivity(activity) {
  const { total, days, chartDays } = activity;
  $("access-summary").textContent = total + " opens in total · Daily counts in UTC, up to " + chartDays + " days.";
  $("access-chart").replaceChildren(accessChart(activity));
  $("access-days").replaceChildren(
    ...days.map(({ date, count }) => group("tr", "", element("td", date), element("td", count))),
  );
}

function readonlyGrants({ invite, account }, directory) {
  const grants = invite.grants.map(({ node, scopes }) => {
    const name = directory.nodes.find((home) => home.id === node)?.name ?? node;
    return element("li", name + ": " + scopes.map((id) => directory.scopes.get(id)).join(", "));
  });
  $("invite-grants").replaceChildren(grants.length ? group("ul", "", ...grants) : element("p", "No access included."));
  $("link-access-help").textContent = !invite.account
    ? "Revoked links cannot change access."
    : account
      ? "Access granted at signup. Current permissions are below."
      : "Access granted at signup. This account was deleted.";
}

function facts({ invite, account, activity, status }) {
  const list = $("entry-facts");
  list.replaceChildren();
  function show(text, value) {
    list.append(element("dt", text), element("dd", value));
  }
  if (!invite) {
    show("Account name", account.username);
    show("Status", status);
    show("Created", when(account.createdAt));
    show("Link", "No link record");
    return;
  }
  show("Link", invite.id);
  show("Status", status);
  show("Created", when(invite.createdAt));
  show("Account created", invite.account ? "Yes" : "No");
  show("Account name", invite.account?.username ?? "No account yet");
  show("Account created at", invite.account ? when(invite.account.createdAt) : "—");
  show("Expires", when(invite.expiresAt));
  show("Last opened", activity.lastAccessAt === null ? "Never" : when(activity.lastAccessAt));
  if (invite.revokedAt !== null) show("Revoked", when(invite.revokedAt));
}
function showLink(url) {
  $("link").value = url ?? "";
  $("new-link").hidden = $("copy").disabled = !url;
}
function expiration(enabled) {
  $("invite-expiration").disabled = $("save-expiration").disabled = !enabled;
  $("expiration-help").textContent = enabled
    ? "Times use your local timezone. Extending an expired, unused link makes it usable again."
    : "Used and revoked links cannot change expiration.";
}

function invitation(entry, directory, created, controller) {
  const { invite, canChangeInvitation } = entry;
  $("link-details").hidden = $("link-access").hidden = false;
  $("invite-expiration").value = localDateTime(invite.expiresAt);
  expiration(canChangeInvitation);
  showActivity(entry.activity);
  if (!canChangeInvitation) return readonlyGrants(entry, directory);
  const name = "Link " + invite.id;
  bindGrants($("invite-grants"), directory, invite.grants, name, name + " includes", (grants) =>
    controller.updateInvite(entry, grants),
  );
  $("link-access-help").textContent =
    "Changes save immediately. The account created from this link receives this access.";
  if (created?.id === invite.id) showLink(created.url);
}

export class AccountsView {
  #controller;
  #rows = new Map();
  #heading = $("details-heading");
  #message = $("detail-notice");
  bind(controller) {
    this.#controller = controller;
    window.addEventListener("hashchange", () => controller.navigate());
    $("create").onclick = (event) => pending(event.currentTarget, () => controller.create());
    $("refresh-details").onclick = () => controller.load();
    $("close-details").onclick = () => controller.dismiss();
    $("copy").onclick = () => this.#copy();
    $("expiration-form").onsubmit = async (event) => {
      event.preventDefault();
      const save = $("save-expiration");
      const timestamp = Date.parse($("invite-expiration").value);
      await pending(save, () => controller.expire(timestamp));
      save.disabled = !controller.current?.canChangeInvitation;
    };
  }
  async #copy() {
    const link = $("link"),
      url = link.value;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      if (link.value === url) this.saved("Link copied.");
    } catch {
      if (link.value !== url) return;
      link.select();
      this.failed("Copy failed. Select the link and copy it.");
    }
  }
  clear() {
    this.rows([], null);
    this.select(null);
    notify("");
  }
  created({ expiresAt }) {
    this.saved("Link created; it expires " + when(expiresAt) + " and is shown only once.");
  }
  saved(text) {
    notify(text, true);
  }
  failed(text) {
    notify(text);
  }
  focusRow(entry) {
    this.#rows.get(entry)?.inspect.focus();
  }
  focusHeading() {
    this.#heading.tabIndex = -1;
    this.#heading.focus();
  }
  select(entry) {
    this.#highlight(entry);
    showLink(null);
    expiration(false);
    this.#message.textContent = "";
    $("details").hidden = !entry;
    for (const area of [$("detail-loading"), $("link-access"), $("account-access"), $("link-details")])
      area.hidden = true;
    for (const node of [$("entry-facts"), $("invite-grants"), $("account-grants"), $("access-chart"), $("access-days")])
      node.replaceChildren();
  }
  #highlight(selected) {
    for (const [entry, { row, inspect }] of this.#rows) {
      row.classList.toggle("selected", entry === selected);
      inspect.setAttribute("aria-expanded", String(entry === selected));
    }
  }
  rows(entries, selected) {
    this.#rows = new Map(entries.map((entry) => [entry, directoryRow(entry, this.#controller)]));
    $("entries").replaceChildren(...Array.from(this.#rows.values(), (item) => item.row));
    $("entries-empty").hidden = !!entries.length;
    this.#highlight(selected);
  }
  loading() {
    this.#message.textContent = "Loading details…";
    $("detail-loading").hidden = false;
  }
  detailError(text) {
    this.#message.textContent = text;
    $("details").hidden = false;
    $("detail-loading").hidden = true;
  }
  details(entry, directory, created) {
    this.#message.textContent = "";
    $("detail-loading").hidden = true;
    this.#heading.textContent = entry.invite ? "Link details" : "Account details";
    facts(entry);
    if (entry.invite) invitation(entry, directory, created, this.#controller);
    if (!entry.account) return;
    $("account-access").hidden = false;
    const { username, grants } = entry.account;
    bindGrants($("account-grants"), directory, grants, username, username + " can open", (selected) =>
      this.#controller.updateAccount(entry, selected),
    );
  }
}
