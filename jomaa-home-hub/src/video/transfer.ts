import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { transfer } from "../bounded-response.js";
import { withTimeout } from "../http/message.js";
import { CameraError } from "./config.js";

type Playback = {
  limit: number;
  timeoutSeconds: number;
  unavailable: string;
  tooLarge: string;
  contentType?: string;
};

const rangeHeaders = ["content-range", "accept-ranges"];
function copyRange(response: Response, res: ServerResponse) {
  for (const name of rangeHeaders) {
    const value = response.headers.get(name);
    if (value !== null) res.setHeader(name, value);
  }
}

/** Forward only playback metadata. Live streams may use different playlist and segment types. */
export async function deliver(
  transport: typeof fetch,
  url: URL,
  policy: Playback,
  req: IncomingMessage,
  res: ServerResponse,
  signal: AbortSignal,
) {
  const deadline = withTimeout(signal, policy.timeoutSeconds * 1000);
  const headers = new Headers({ "Accept-Encoding": "identity" });
  if (req.headers.range) headers.set("Range", req.headers.range);
  const tooLarge = () => new CameraError(502, policy.tooLarge);
  const unavailable = () => new CameraError(503, policy.unavailable);
  let upstream: Response | undefined;
  try {
    upstream = await transport(url, { headers, signal: deadline, redirect: "manual" });
    const { status } = upstream;
    const type = upstream.headers.get("content-type");
    const length = upstream.headers.get("content-length");
    if (policy.contentType && status === 416) {
      await upstream.body?.cancel();
      const range = upstream.headers.get("content-range");
      if (range !== null) res.setHeader("Content-Range", range);
      res.writeHead(416, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (policy.contentType && status === 404) throw new CameraError(404, "Recording is no longer available");
    if (status !== 200 && status !== 206) throw unavailable();
    if (policy.contentType && type?.split(";")[0]?.trim() !== policy.contentType) throw unavailable();
    if (length !== null && Number(length) > policy.limit) throw tooLarge();

    res.statusCode = status;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (type) res.setHeader("Content-Type", policy.contentType ?? type);
    if (policy.contentType && length !== null) res.setHeader("Content-Length", length);
    copyRange(upstream, res);
    await transfer(upstream, policy.limit, tooLarge, async (chunk) => {
      deadline.throwIfAborted();
      if (!res.write(chunk)) await once(res, "drain", { signal: deadline });
    });
    res.end();
  } catch (error) {
    if (upstream && !upstream.bodyUsed) await upstream.body?.cancel().catch(() => undefined);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    for (const header of [...rangeHeaders, "content-length"]) res.removeHeader(header);
    if (error instanceof CameraError) throw error;
    throw new CameraError(deadline.aborted ? 504 : 503, policy.unavailable);
  }
}
