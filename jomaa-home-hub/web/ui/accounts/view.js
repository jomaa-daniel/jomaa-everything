import { $, element, notify, when, action } from "../dom.js";
import { accessChart, localDateTime } from "./activity.js";
import { bindGrants } from "./grants.js";

function pending(button, work) {
  button.disabled = true;
  return work().finally(() => (button.disabled = false));
}

export class AccountsView {
  #controller;
  #rows = new Map();
  bind(controller) {
    this.#controller = controller;
    $("close-details").onclick = () => controller.dismiss();
    $("refresh-details").onclick = () => controller.load();
    $("create").onclick = () => pending($("create"), () => controller.create());
    window.addEventListener("hashchange", () => controller.navigate());
    $("expiration-form").onsubmit = async (event) => {
      event.preventDefault();
      const control = $("save-expiration");
      control.disabled = true;
      await controller.expire(new Date($("invite-expiration").value).getTime());
      control.disabled = !controller.current?.canChangeInvitation;
    };
    const link = $("link");
    $("copy").onclick = async () => {
      const value = link.value;
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        if (value !== link.value) return;
        link.select();
        this.failed("Copy failed. Select the link and copy it.");
        return;
      }
      if (value === link.value) this.saved("Link copied.");
    };
  }
  clear() {
    this.#rows.clear();
    $("entries").replaceChildren();
    this.select(null);
    notify("");
  }
  saved(message) {
    notify(message, true);
  }
  failed(message) {
    notify(message);
  }
  created(invite) {
    this.saved(`Link created; it expires ${when(invite.expiresAt)} and is shown only once.`);
  }
  focusRow(entry) {
    this.#rows.get(entry)?.querySelector("button")?.focus();
  }
  focusHeading() {
    $("details-heading").tabIndex = -1;
    $("details-heading").focus();
  }
  select(entry) {
    this.#highlight(entry);
    $("details").hidden = !entry;
    $("link").value = "";
    $("copy").disabled = true;
    $("invite-expiration").disabled = $("save-expiration").disabled = true;
    for (const id of ["new-link", "detail-loading", "link-access", "account-access", "link-details"])
      $(id).hidden = true;
    for (const id of ["entry-facts", "invite-grants", "account-grants", "access-chart", "access-days"])
      $(id).replaceChildren();
    $("detail-notice").textContent = "";
  }
  #highlight(entry) {
    for (const [item, row] of this.#rows) {
      row.classList.toggle("selected", item === entry);
      row.querySelector("button").setAttribute("aria-expanded", String(item === entry));
    }
  }
  rows(entries, selected) {
    this.#rows.clear();
    for (const item of entries) this.#rows.set(item, this.#row(item));
    $("entries").replaceChildren(...this.#rows.values());
    $("entries-empty").hidden = entries.length !== 0;
    this.#highlight(selected);
  }
  #row(entry) {
    const { invite, account } = entry;
    const row = element("tr");
    if (invite) row.dataset.inviteId = invite.id;
    if (account) row.dataset.account = account.username;
    row.dataset.key = entry.hash;
    row.dataset.focusKey = entry.hash;
    const inspect = action(
      "Inspect",
      invite ? `Inspect link ${invite.id}` : `Inspect account ${account.username}`,
      "",
      () => this.#controller.select(entry),
    );
    inspect.setAttribute("aria-controls", "details");
    const actions = element("div", undefined, "row-actions");
    actions.append(inspect);
    if (entry.canChangeInvitation)
      actions.append(
        action("Revoke", `Revoke link ${invite.id}`, "danger", (event) =>
          pending(event.currentTarget, () => this.#controller.revoke(entry)),
        ),
      );
    if (account)
      actions.append(
        action("Delete account", `Delete account ${account.username}`, "danger", (event) => {
          if (confirm(`Delete ${account.username}? They are signed out everywhere.`))
            return pending(event.currentTarget, () => this.#controller.remove(entry));
        }),
      );
    const cell = element("td", undefined, "commands");
    cell.append(actions);
    row.append(
      element("td", invite?.id ?? "—", "link-id"),
      element("td", account?.username ?? invite?.account?.username ?? "Not created", "username"),
      element("td", entry.status, "state"),
      element("td", when(entry.createdAt), "created-at"),
      element("td", invite ? when(invite.expiresAt) : "—", "expires-at"),
      cell,
    );
    row.onclick = (event) => {
      if (!event.target.closest("button")) this.#controller.select(entry);
    };
    return row;
  }
  loading() {
    $("detail-notice").textContent = "Loading details…";
    $("detail-loading").hidden = false;
  }
  detailError(message) {
    $("details").hidden = false;
    $("detail-loading").hidden = true;
    $("detail-notice").textContent = message;
  }
  details(entry, directory, created) {
    const { invite, account, activity } = entry;
    $("detail-loading").hidden = true;
    $("detail-notice").textContent = "";
    $("details-heading").textContent = invite ? "Link details" : "Account details";
    const facts = invite
      ? [
          ["Link", invite.id],
          ["Status", entry.status],
          ["Created", when(invite.createdAt)],
          ["Account created", invite.account ? "Yes" : "No"],
          ["Account name", invite.account?.username ?? "No account yet"],
          ["Account created at", invite.account ? when(invite.account.createdAt) : "—"],
          ["Expires", when(invite.expiresAt)],
          ["Last opened", activity.lastAccessAt === null ? "Never" : when(activity.lastAccessAt)],
        ]
      : [
          ["Account name", account.username],
          ["Status", entry.status],
          ["Created", when(account.createdAt)],
          ["Link", "No link record"],
        ];
    if (invite && invite.revokedAt !== null) facts.push(["Revoked", when(invite.revokedAt)]);
    $("entry-facts").replaceChildren(...facts.flatMap(([name, value]) => [element("dt", name), element("dd", value)]));
    if (invite) this.#invite(entry, directory, created);
    if (account) {
      $("account-access").hidden = false;
      bindGrants(
        $("account-grants"),
        directory.options,
        account.grants,
        account.username,
        account.username + " can open",
        (grants) => this.#controller.updateAccount(entry, grants),
      );
    }
  }
  #invite(entry, directory, created) {
    const { invite, account, activity } = entry;
    $("link-access").hidden = $("link-details").hidden = false;
    const identity = `Link ${invite.id}`;
    if (entry.canChangeInvitation) {
      bindGrants($("invite-grants"), directory.options, invite.grants, identity, identity + " includes", (grants) =>
        this.#controller.updateInvite(entry, grants),
      );
      $("link-access-help").textContent =
        "Changes save immediately. The account created from this link receives this access.";
      if (created?.id === invite.id) {
        $("new-link").hidden = false;
        $("link").value = created.url;
        $("copy").disabled = false;
      }
    } else {
      const list = element("ul");
      for (const grant of invite.grants) {
        const home = directory.nodes.find((node) => node.id === grant.node)?.name ?? grant.node;
        list.append(element("li", `${home}: ${grant.scopes.map((scope) => directory.scopes.get(scope)).join(", ")}`));
      }
      $("invite-grants").append(invite.grants.length ? list : element("p", "No access included."));
      $("link-access-help").textContent = invite.account
        ? account
          ? "Access granted at signup. Current permissions are below."
          : "Access granted at signup. This account was deleted."
        : "Revoked links cannot change access.";
    }
    $("invite-expiration").value = localDateTime(invite.expiresAt);
    $("invite-expiration").disabled = $("save-expiration").disabled = !entry.canChangeInvitation;
    $("expiration-help").textContent = entry.canChangeInvitation
      ? "Times use your local timezone. Extending an expired, unused link makes it usable again."
      : "Used and revoked links cannot change expiration.";
    this.#showActivity(activity);
  }

  #showActivity(activity) {
    const { total, days, chartDays } = activity;
    $("access-summary").textContent = total + " opens in total · Daily counts in UTC, up to " + chartDays + " days.";
    $("access-chart").replaceChildren(accessChart(activity));
    const table = $("access-days");
    table.replaceChildren();
    for (const { date, count } of days) {
      const row = table.insertRow();
      row.insertCell().textContent = date;
      row.insertCell().textContent = count;
    }
  }
}
