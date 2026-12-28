import { RequestScope } from "/home/request-scope.js";
const $ = (id) => document.getElementById(id);
const boards = "/api/pico-boards";
const boardPath = (id) => boards + "/" + encodeURIComponent(id);
const href = (id) => location.origin + location.pathname + "?board=" + encodeURIComponent(id);
const recipient = $("board-recipient");
const dialog = $("board-sharing");
const status = (message) => ($("share-status").textContent = message);
const stamp = (board) => new Date(board.createdAt).toLocaleString();

export async function sharedDrawing(client, id, signal) {
  return client.request(boardPath(id), { signal });
}

export async function simulateSharedDrawing(client, id, simulation, signal) {
  return client.request(boardPath(id) + "/simulate", { method: "POST", body: { simulation }, signal });
}

export async function sharedLinks(client, active, signal) {
  const { boards: copies } = await client.request(boards, { signal });
  if (signal.aborted) return;
  const links = $("shared-drawings");
  links.hidden = copies.length === 0;
  links.replaceChildren("Shared boards");
  for (const copy of copies) {
    const link = document.createElement("a");
    link.href = href(copy.id);
    link.textContent = stamp(copy);
    if (active === copy.id) link.setAttribute("aria-current", "page");
    links.append(link);
  }
  return copies[0]?.id;
}

export function setupSharing(client, snapshot) {
  let latest;
  const scope = new RequestScope();
  const opening = scope.operation();
  const posting = scope.operation();
  function help() {
    $("share-help").textContent = recipient.value
      ? "Grants Shared Pico boards to this account. Its existing permissions stay the same."
      : "One person can use this invite to create an account. Manage expiration and permissions in Accounts.";
  }
  recipient.onchange = help;
  async function access(request) {
    const { boards: copies } = await client.request(boards, { signal: request.signal });
    if (!request.isCurrent()) return;
    $("board-access").replaceChildren();
    for (const copy of copies) {
      const row = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = (copy.username ?? "Pending invite") + " · " + stamp(copy);
      const revoke = document.createElement("button");
      revoke.textContent = "Revoke";
      revoke.onclick = async () => {
        if (!confirm("Stop sharing this copy?")) return;
        revoke.disabled = true;
        const current = scope.operation().begin();
        try {
          await client.request(boardPath(copy.id), { method: "DELETE", signal: current.signal });
          if (!current.isCurrent()) return;
          row.remove();
          if (latest === copy.id) $("board-link").hidden = true;
          status("Sharing revoked.");
        } catch (error) {
          if (!current.isCurrent()) return;
          status(error.message);
          revoke.disabled = false;
        } finally {
          current.finish();
        }
      };
      row.append(label, revoke);
      $("board-access").append(row);
    }
  }
  function clear() {
    latest = undefined;
    scope.reset();
    $("board-link").hidden = true;
    $("board-url").value = "";
    recipient.replaceChildren();
    $("board-access").replaceChildren();
    status("");
  }
  $("share-board").onclick = async () => {
    clear();
    const request = opening.begin();
    dialog.showModal();
    $("create-board-link").disabled = true;
    try {
      const { accounts } = await client.request("/api/accounts", { signal: request.signal });
      if (!dialog.open || !request.isCurrent()) return;
      recipient.append(new Option("Invite a new account", ""));
      for (const account of accounts) recipient.append(new Option(account.username, account.username));
      help();
      await access(request);
      if (request.isCurrent()) $("create-board-link").disabled = false;
    } catch (error) {
      if (request.isCurrent()) status(error.message);
    } finally {
      request.finish();
    }
  };
  $("close-sharing").onclick = () => dialog.close();
  dialog.onclose = clear;
  $("create-share").onsubmit = async (event) => {
    event.preventDefault();
    $("create-board-link").disabled = true;
    $("board-link").hidden = true;
    const request = posting.begin();
    status("Creating copy…");
    try {
      const { id, token } = await client.request(boards, {
        method: "POST",
        signal: request.signal,
        body: { username: recipient.value || null, ...snapshot() },
      });
      if (!dialog.open || !request.isCurrent()) return;
      latest = id;
      $("board-url").value = token ? location.origin + "/join#" + token : href(id);
      $("board-link").hidden = false;
      status(
        token
          ? "Copy this one-time invitation before closing."
          : "Only the selected account and the owner can open this copy.",
      );
      await access(request);
    } catch (error) {
      if (request.isCurrent()) status(error.message);
    } finally {
      if (request.isCurrent()) $("create-board-link").disabled = false;
      request.finish();
    }
  };
  $("copy-board").onclick = async () => {
    const field = $("board-url");
    try {
      await navigator.clipboard.writeText(field.value);
      status("Link copied.");
    } catch {
      field.select();
      status("Select and copy the link.");
    }
  };
  return clear;
}
