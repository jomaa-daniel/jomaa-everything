import { createJsonClient } from "./json-client.js";
import { pagePath, linkedPath, prefetchQueue, warm } from "./ui/shell/links.js";

function count(event) {
  const path = linkedPath(event.target.closest?.("a[href]"));
  if (!path) return;
  void fetch("/api/clicks", {
    method: "POST",
    keepalive: true,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  }).catch(() => {});
}

async function prefetch() {
  const linked = new Set(Array.from(document.links, linkedPath).filter(Boolean));
  if (!linked.size) return;
  const { pages, concurrency } = await createJsonClient().get("/api/prefetch");
  const loaded = new Set([pagePath(location)]);
  for (const { name } of performance.getEntriesByType("resource")) {
    const { origin, pathname, search } = new URL(name);
    if (origin === location.origin) loaded.add(pathname + search);
  }
  return warm(prefetchQueue(linked, loaded, pages), concurrency);
}

document.addEventListener("click", count);
document.addEventListener("auxclick", (event) => {
  if (event.button === 1) count(event);
});
function idle() {
  if (navigator.connection?.saveData) return;
  const start = () => void prefetch().catch(() => {});
  if (window.requestIdleCallback) window.requestIdleCallback(start);
  else queueMicrotask(start);
}
if (document.readyState === "complete") idle();
else window.addEventListener("load", idle, { once: true });
