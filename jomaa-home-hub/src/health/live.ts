import { eventStream } from "../http/message.js";
import { settings } from "../settings.js";
import type { RequestContext } from "../http/router.js";
import type { I2CStore } from "./i2c.js";

enum Event {
  Snapshot = "snapshot",
  Capture = "capture",
  Keepalive = "keepalive",
}

/** Owns exactly one subscription until disconnect, access loss or queue overflow. */
export function openCapture(store: I2CStore, id: string, context: RequestContext) {
  const { res, signal, canContinue } = context;
  const { liveRows, keepaliveSeconds, reconnectMilliseconds } = settings.i2c;
  const initial = store.logs(id, liveRows);
  const backlog: string[] = [];
  let closed = false;
  let paused = false;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    unsubscribe();
    backlog.length = 0;
    if (!res.writableEnded && !res.destroyed) res.end();
  }
  function permitted() {
    if (closed) return false;
    if (canContinue()) return true;
    res.write(eventStream.denied);
    close();
    return false;
  }
  function drain() {
    paused = false;
    while (backlog.length && permitted()) {
      const frame = backlog.shift();
      if (frame && !res.write(frame)) {
        paused = true;
        return;
      }
    }
  }
  function publish(event: Event, data: unknown) {
    if (!permitted()) return;
    if (backlog.length >= liveRows) {
      close();
      return;
    }
    backlog.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (!paused) drain();
  }
  const unsubscribe = store.subscribe(id, (item) => {
    publish(Event.Capture, item);
  });
  const timer = setInterval(() => {
    publish(Event.Keepalive, {});
  }, keepaliveSeconds * 1000);
  timer.unref();
  res.once("close", close);
  res.once("error", close);
  res.on("drain", drain);
  signal.addEventListener("abort", close, { once: true });
  res.writeHead(200, {
    "Content-Type": eventStream.contentType,
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  paused = !res.write(`retry: ${reconnectMilliseconds}\n\n`);
  publish(Event.Snapshot, initial);
}
