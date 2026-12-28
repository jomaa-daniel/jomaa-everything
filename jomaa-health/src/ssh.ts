export async function sshBanner(url: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, { headers: { Upgrade: "websocket" }, signal });
  const socket = res.webSocket;
  if (socket === null) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}: the tunnel did not open a WebSocket`);
  }
  socket.binaryType = "arraybuffer";
  socket.accept();
  return new Promise<string>((resolve, reject) => {
    const decoder = new TextDecoder();
    let received = "";
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", aborted);
      settle();
      try {
        socket.close(1000);
      } catch {
        // The socket is already closed.
      }
    };
    const aborted = () => finish(() => reject(signal.reason));
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    socket.addEventListener("message", (event) => {
      const data: unknown = event.data;
      if (typeof data === "string") received += data;
      else if (data instanceof ArrayBuffer) received += decoder.decode(data, { stream: true });
      else return finish(() => reject(new Error("the SSH WebSocket sent an unknown frame type")));
      const end = received.indexOf("\n");
      if (end >= 0) finish(() => resolve(received.slice(0, end)));
    });
    socket.addEventListener("close", () =>
      finish(() => reject(new Error("the tunnel closed before the SSH greeting"))),
    );
    socket.addEventListener("error", () => finish(() => reject(new Error("the SSH WebSocket failed"))));
  });
}
