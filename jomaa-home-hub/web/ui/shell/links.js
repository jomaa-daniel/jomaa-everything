export function linkedPaths(anchors, here) {
  const paths = new Set();
  for (const anchor of anchors) {
    if (anchor.origin !== location.origin) continue;
    const path = anchor.pathname.replace(/(.)\/$/, "$1");
    if (path !== here) paths.add(path);
  }
  return paths;
}

export function prefetchQueue(linked, loaded, pages) {
  const queue = [];
  for (const { path, assets } of pages) {
    if (!linked.has(path)) continue;
    for (const url of [path, ...assets]) {
      if (loaded.has(url)) continue;
      loaded.add(url);
      queue.push(url);
    }
  }
  return queue;
}

async function requestFile(url) {
  const link = document.createElement("link");
  if (!link.relList.supports("prefetch")) {
    try {
      await (await fetch(url, { credentials: "same-origin", priority: "low" })).arrayBuffer();
    } catch {}
    return;
  }
  await new Promise((resolve) => {
    link.rel = "prefetch";
    link.href = url;
    link.onload = link.onerror = resolve;
    document.head.append(link);
  });
}
export async function warm(queue, concurrency) {
  const tasks = queue.values();
  async function consume() {
    for (const url of tasks) await requestFile(url);
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, consume));
}
