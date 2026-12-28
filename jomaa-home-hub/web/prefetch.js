import { createJsonClient } from "./json-client.js";
import { linkedPaths, prefetchQueue, warm } from "./ui/shell/links.js";

const here = location.pathname.replace(/(.)\/$/, "$1");
function count(event) {
  if (event.type === "auxclick" && event.button !== 1) return;
  const anchor = event.target.closest?.("a[href]");
  if (!anchor) return;
  const [path] = linkedPaths([anchor], here);
  if (!path) return;
  void fetch("/api/clicks", {
    method: "POST",
    keepalive: true,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  }).catch(() => {});
}
async function start() {
  if (navigator.connection?.saveData) return;
  const targets = linkedPaths(document.links, here);
  if (!targets.size) return;
  const { pages, concurrency } = await createJsonClient().request("/api/prefetch");
  const seen = new Set([here]);
  for (const resource of performance.getEntriesByType("resource")) {
    const url = new URL(resource.name);
    if (url.origin === location.origin) seen.add(url.pathname + url.search);
  }
  const queue = prefetchQueue(targets, seen, pages);
  await warm(queue, concurrency);
}
document.addEventListener("click", count);
document.addEventListener("auxclick", count);
const idle = () => {
  const run = () => void start().catch(() => {});
  if (window.requestIdleCallback) window.requestIdleCallback(run);
  else queueMicrotask(run);
};
if (document.readyState === "complete") idle();
else window.addEventListener("load", idle, { once: true });
