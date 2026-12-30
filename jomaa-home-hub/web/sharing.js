import { accountTag } from "../dist/access/protocol.js";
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

export function setupSharing(client, snapshot) {
  const modal = $("board-sharing"),
    account = $("board-recipient"),
    create = $("create-board-link");
  const link = $("board-url"),
    result = $("board-link"),
    access = $("board-access");
  const requests = new RequestScope(),
    update = requests.operation(),
    copy = requests.operation();
  const recipients = new WeakMap();
  const removing = new Map();
  const revoked = new Set();
  const selected = () => recipients.get(account.selectedOptions[0]);
  let latest;
  function message(text) {
    $("share-status").textContent = text;
  }
  function clear() {
    requests.reset();
    removing.clear();
    revoked.clear();
    latest = undefined;
    account.replaceChildren();
    access.replaceChildren();
    result.hidden = create.disabled = true;
    link.value = "";
    message("");
  }
  function describe() {
    $("share-help").textContent = selected()
      ? "Grants Shared Pico boards to this account. Its existing permissions stay the same."
      : "One person can use this invite to create an account. Manage expiration and permissions in Accounts.";
  }
  function row(entry) {
    const node = element("div");
    const remove = element("button", "Revoke");
    remove.onclick = () => {
      if (!confirm("Stop sharing this copy?")) return;
      removing.set(entry.id, node);
      remove.disabled = true;
      void requests.operation().run(
        (signal) => client.request(path(entry.id), { signal, method: "DELETE" }),
        () => {
          revoked.add(entry.id);
          node.remove();
          if (latest === entry.id) result.hidden = true;
          message("Sharing revoked.");
        },
        (error) => {
          remove.disabled = false;
          message(error.message);
        },
        () => removing.delete(entry.id),
      );
    };
    node.append(element("span", [entry.username ?? "Pending invite", timestamp(entry)].join(" · ")), remove);
    return node;
  }
  function refresh(send, display) {
    create.disabled = true;
    return update.run(
      send,
      async (response, request) => {
        if (!modal.open) return;
        display(response);
        const boards = await list(client, request.signal);
        if (!request.isCurrent() || !modal.open) return;
        // A list can arrive on either side of a concurrent revocation.
        const visible = boards.filter((board) => !revoked.has(board.id));
        access.replaceChildren(...visible.map((board) => removing.get(board.id) ?? row(board)));
      },
      (error) => message(error.message),
      () => {
        create.disabled = selected() === undefined;
      },
    );
  }
  $("share-board").onclick = () => {
    clear();
    modal.showModal();
    void refresh(
      (signal) => client.get("/api/accounts", signal),
      ({ accounts }) => {
        account.replaceChildren(
          ...[null, ...accounts].map((recipient) => {
            const option = new Option(recipient?.username ?? "Invite a new account", recipient?.username ?? "");
            recipients.set(option, recipient);
            return option;
          }),
        );
        describe();
      },
    );
  };
  $("create-share").onsubmit = (event) => {
    event.preventDefault();
    const recipient = selected();
    if (create.disabled || recipient === undefined) return;
    copy.cancel();
    result.hidden = true;
    message("Creating copy…");
    void refresh(
      (signal) =>
        client.request(resource, {
          method: "POST",
          signal,
          body: { username: recipient?.username ?? null, ...snapshot() },
          ifMatch: recipient ? accountTag(recipient) : undefined,
        }),
      ({ id, token }) => {
        latest = id;
        link.value = token ? new URL("/join#" + token, location.origin).href : boardUrl(id);
        result.hidden = false;
        message(
          token
            ? "Copy this one-time invitation before closing."
            : "Only the selected account and the owner can open this copy.",
        );
      },
    );
  };
  $("copy-board").onclick = () =>
    copy.run(
      () => navigator.clipboard.writeText(link.value),
      () => message("Link copied."),
      () => {
        link.select();
        message("Select and copy the link.");
      },
    );
  modal.onclose = clear;
  account.onchange = describe;
  $("close-sharing").onclick = () => modal.close();
  return clear;
}
