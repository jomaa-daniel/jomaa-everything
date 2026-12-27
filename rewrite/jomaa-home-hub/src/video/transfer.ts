import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import { CameraError } from "./config.js";

import { transfer } from "../bounded-response.js";

type Playback = {
  limit: number;
  timeoutSeconds: number;
  unavailable: string;
  tooLarge: string;
  contentType?: string;
};

async function unavailable(response: Response, reason: CameraError): Promise<never> {
  await response.body?.cancel();
  throw reason;
}

/** The live and recorded transports expose only range and media metadata to the browser. */
export async function deliver(
  transport: typeof fetch,
  url: URL,
  policy: Playback,
  req: IncomingMessage,
  res: ServerResponse,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(policy.timeoutSeconds * 1000)]);
  const headers: Record<string, string> = { "Accept-Encoding": "identity" };
  if (req.headers.range) headers["Range"] = req.headers.range;
  try {
    const response = await transport(url, { headers, redirect: "manual", signal: deadline });
    if (policy.contentType && response.status === 416) {
      await response.body?.cancel();
      const range = response.headers.get("content-range");
      if (range !== null) res.setHeader("Content-Range", range);
      res.writeHead(416, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    if (response.status !== 200 && response.status !== 206) {
      if (policy.contentType && response.status === 404)
        return await unavailable(response, new CameraError(404, "Recording is no longer available"));
      return await unavailable(response, new CameraError(503, policy.unavailable));
    }
    const type = response.headers.get("content-type");
    if (policy.contentType && type?.split(";")[0]?.trim() !== policy.contentType) {
      return await unavailable(response, new CameraError(503, policy.unavailable));
    }
    const length = response.headers.get("content-length");
    if (length !== null && Number(length) > policy.limit) {
      return await unavailable(response, new CameraError(502, policy.tooLarge));
    }
    res.statusCode = response.status;
    if (type) res.setHeader("Content-Type", policy.contentType ?? type);
    if (policy.contentType && length !== null) res.setHeader("Content-Length", length);
    for (const name of ["content-range", "accept-ranges"]) {
      const value = response.headers.get(name);
      if (value !== null) res.setHeader(name, value);
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    await transfer(
      response,
      policy.limit,
      () => new CameraError(502, policy.tooLarge),
      async (chunk) => {
        deadline.throwIfAborted();
        if (!res.write(chunk)) await once(res, "drain", { signal: deadline });
      },
    );
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.removeHeader("content-length");
    res.removeHeader("content-range");
    res.removeHeader("accept-ranges");
    if (error instanceof CameraError) throw error;
    throw new CameraError(deadline.aborted ? 504 : 503, policy.unavailable);
  }
}
