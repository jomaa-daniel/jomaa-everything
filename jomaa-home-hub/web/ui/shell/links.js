export const pagePath = (link) => link.pathname.replace(/(.)\/$/, "$1");
export function linkedPath(anchor) {
  if (anchor?.origin !== location.origin) return;
  const path = pagePath(anchor);
  if (path !== pagePath(location)) return path;
}

export function prefetchQueue(linked, loaded, pages) {
  const queue = new Set();
  for (const { path, assets } of pages) {
    if (!linked.has(path)) continue;
    for (const url of [path, ...assets]) if (!loaded.has(url)) queue.add(url);
  }
  return [...queue];
}

async function requestFile(url) {
  const link = document.createElement("link");
  if (!link.relList.supports("prefetch")) {
    const response = await fetch(url, { credentials: "same-origin", priority: "low" });
    return response.arrayBuffer();
  }
  return new Promise((resolve) => {
    link.onload = link.onerror = resolve;
    link.rel = "prefetch";
    link.href = url;
    document.head.append(link);
  });
}

export async function warm(queue, concurrency) {
  const urls = queue.values();
  async function worker() {
    for (const url of urls) await requestFile(url).catch(() => {});
  }
  await Promise.all(queue.slice(0, concurrency).map(worker));
}
