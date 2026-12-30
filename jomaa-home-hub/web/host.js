import { createJsonClient } from "./json-client.js";
import { $, element, group, mountPage } from "./ui/dom.js";
import { RequestScope } from "./request-scope.js";

const read = new RequestScope().operation();
const client = createJsonClient();
const host = $("host");
function show({ hostname, addresses }) {
  const rows = addresses.map(({ address, interface: name }) => group("li", "", element("code", address), " " + name));
  $("host-name").textContent = hostname;
  $("host-addresses").replaceChildren(...rows);
  host.hidden = false;
}
mountPage(
  () =>
    read.run(
      (signal) => client.get("/api/host", signal),
      show,
      () => (host.hidden = true),
    ),
  read.cancel,
);
