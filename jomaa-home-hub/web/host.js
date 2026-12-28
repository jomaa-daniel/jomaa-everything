import { createJsonClient } from "./json-client.js";
import { $, element, mountPage } from "./ui/dom.js";
import { RequestScope } from "./request-scope.js";

const host = new RequestScope().operation();
const client = createJsonClient();
function showHost() {
  return host.run(
    (signal) => client.request("/api/host", { signal }),
    ({ hostname, addresses }) => {
      $("host-name").textContent = hostname;
      $("host-addresses").replaceChildren(
        ...addresses.map(({ address, interface: name }) => {
          const row = element("li");
          row.append(element("code", address), " " + name);
          return row;
        }),
      );
      $("host").hidden = false;
    },
    () => ($("host").hidden = true),
  );
}
mountPage(showHost, host.cancel);
