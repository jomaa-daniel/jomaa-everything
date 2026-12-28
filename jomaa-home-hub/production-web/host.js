// Shows the owner the server's name and IPv4 addresses on the home page.
const section = document.getElementById("host");
const response = await fetch("/api/host", { headers: { Accept: "application/json" } });
if (response.ok) {
  /** @type {{ hostname: string, addresses: { interface: string, address: string }[] }} */
  const host = await response.json();
  document.getElementById("host-name").textContent = host.hostname;
  const list = document.getElementById("host-addresses");
  for (const { interface: name, address } of host.addresses) {
    const item = document.createElement("li");
    const value = document.createElement("code");
    value.textContent = address;
    item.append(value, ` ${name}`);
    list.append(item);
  }
  section.hidden = false;
}
