import { RequestScope } from "/home/request-scope.js";
import { $, element } from "./ui/board/dom.js";

const resource = "/api/pico-boards";
const path = (id) => [resource, encodeURIComponent(id)].join("/");
const timestamp = ({ createdAt }) => new Date(createdAt).toLocaleString();
function boardUrl(id) {
  const address = new URL(location.pathname, location.origin);
  address.searchParams.set("board", id);
  return address.href;
}
async function list(client, signal) {
  const response = await client.request(resource, { signal });
  return response.boards;
}
export function sharedDrawing(client, id, signal) {
  const endpoint = path(id);
  return client.request(endpoint, { signal });
}
export function simulateSharedDrawing(client, id, simulation, signal) {
  const endpoint = path(id) + "/simulate";
  return client.request(endpoint, { method: "POST", signal, body: { simulation } });
}
export async function sharedLinks(client, active, signal) {
  const items = await list(client, signal);
  if (signal.aborted) return;
  const navigation = $("shared-drawings");
  const anchors = items.map((entry) => {
    const link = element("a", timestamp(entry));
    link.href = boardUrl(entry.id);
    if (entry.id === active) link.setAttribute("aria-current", "page");
    return link;
  });
  navigation.replaceChildren("Shared boards", ...anchors);
  navigation.hidden = !items.length;
  return items[0]?.id;
}

class SharingDialog {
  requests = new RequestScope();
  refresh = this.requests.operation();
  copyLink = this.requests.operation();
  modal = $("board-sharing");
  account = $("board-recipient");
  create = $("create-board-link");
  link = $("board-url");
  result = $("board-link");
  access = $("board-access");
  constructor(client, snapshot) {
    this.client = client;
    this.snapshot = snapshot;
  }
  message(text) {
    $("share-status").textContent = text;
  }
  describe() {
    const existing = "Grants Shared Pico boards to this account. Its existing permissions stay the same.";
    const signup =
      "One person can use this invite to create an account. Manage expiration and permissions in Accounts.";
    $("share-help").textContent = this.account.value ? existing : signup;
  }
  clear() {
    this.requests.reset();
    this.latest = null;
    this.account.replaceChildren();
    this.access.replaceChildren();
    this.link.value = "";
    this.result.hidden = true;
    this.message("");
  }
  async update(action) {
    const request = this.refresh.begin();
    const active = () => request.isCurrent() && this.modal.open;
    this.create.disabled = true;
    try {
      const display = await action(request.signal);
      if (!active()) return;
      display();
      const copies = await list(this.client, request.signal);
      if (active()) this.access.replaceChildren(...copies.map((entry) => this.row(entry)));
    } catch (error) {
      if (active()) this.message(error.message);
    } finally {
      if (active()) this.create.disabled = false;
      request.finish();
    }
  }
  open() {
    this.clear();
    this.modal.showModal();
    return this.update(async (signal) => {
      const { accounts } = await this.client.request("/api/accounts", { signal });
      return () => {
        const recipients = accounts.map(({ username }) => new Option(username, username));
        this.account.replaceChildren(new Option("Invite a new account", ""), ...recipients);
        this.describe();
      };
    });
  }
  share() {
    this.result.hidden = true;
    this.message("Creating copy…");
    return this.update(async (signal) => {
      const body = { username: this.account.value || null, ...this.snapshot() };
      const { id, token } = await this.client.request(resource, { method: "POST", body, signal });
      return () => {
        this.latest = id;
        this.link.value = token ? new URL("/join#" + token, location.origin).href : boardUrl(id);
        this.result.hidden = false;
        this.message(
          token
            ? "Copy this one-time invitation before closing."
            : "Only the selected account and the owner can open this copy.",
        );
      };
    });
  }
  row(entry) {
    const container = element("div");
    const title = [entry.username ?? "Pending invite", timestamp(entry)].join(" · ");
    const remove = element("button", "Revoke");
    remove.onclick = () => this.revoke(entry, container, remove);
    container.append(element("span", title), remove);
    return container;
  }
  async revoke(entry, row, button) {
    if (!confirm("Stop sharing this copy?")) return;
    const task = this.requests.operation().begin();
    button.disabled = true;
    try {
      await this.client.request(path(entry.id), { signal: task.signal, method: "DELETE" });
      if (!task.isCurrent()) return;
      row.remove();
      if (this.latest === entry.id) this.result.hidden = true;
      this.message("Sharing revoked.");
    } catch (error) {
      if (task.isCurrent()) {
        button.disabled = false;
        this.message(error.message);
      }
    } finally {
      task.finish();
    }
  }
  async copy() {
    const task = this.copyLink.begin();
    try {
      await navigator.clipboard.writeText(this.link.value);
      if (task.isCurrent()) this.message("Link copied.");
    } catch {
      if (task.isCurrent()) {
        this.link.select();
        this.message("Select and copy the link.");
      }
    } finally {
      task.finish();
    }
  }
}

export function setupSharing(client, snapshot) {
  const dialog = new SharingDialog(client, snapshot);
  const clear = () => dialog.clear();
  dialog.modal.onclose = clear;
  dialog.account.onchange = () => dialog.describe();
  $("share-board").onclick = () => dialog.open();
  $("close-sharing").onclick = () => dialog.modal.close();
  $("copy-board").onclick = () => dialog.copy();
  $("create-share").onsubmit = (event) => {
    event.preventDefault();
    return dialog.share();
  };
  return clear;
}
