import { createJsonClient } from "./json-client.js";
import { $, element } from "./ui/dom.js";
import { RequestScope } from "./request-scope.js";

const host = new RequestScope().operation();
async function showHost() {
  const request = host.begin();
  try {
    const { hostname, addresses } = await createJsonClient().request("/api/host", { signal: request.signal });
    if (!request.isCurrent()) return;
    $("host-name").textContent = hostname;
    $("host-addresses").replaceChildren(
      ...addresses.map(({ address, interface: name }) => {
        const row = element("li");
        row.append(element("code", address), " " + name);
        return row;
      }),
    );
    $("host").hidden = false;
  } catch {
    if (request.isCurrent()) $("host").hidden = true;
  } finally {
    request.finish();
  }
}
window.addEventListener("pagehide", () => host.cancel());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void showHost();
});
void showHost();
