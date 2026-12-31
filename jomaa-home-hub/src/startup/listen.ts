import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer as http, type RequestListener, type Server } from "node:http";
import { createServer as https } from "node:https";
import { parseListen } from "../config.js";
import { runtime } from "../runtime-settings.js";
import type { Lifetime } from "./lifetime.js";

function createServer(handle: RequestListener, env: NodeJS.ProcessEnv) {
  const { HUB_TLS_CERT: cert, HUB_TLS_KEY: key } = env;
  const limits = { requestTimeout: runtime.requestTimeoutMs, headersTimeout: runtime.headersTimeoutMs };
  if (!cert && !key) return http(limits, handle);
  if (!cert || !key) throw new Error("set both HUB_TLS_CERT and HUB_TLS_KEY");
  return https({ ...limits, minVersion: "TLSv1.2", cert: readFileSync(cert), key: readFileSync(key) }, handle);
}

function drain(server: Server) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      server.closeAllConnections();
    }, runtime.closeTimeoutMs).unref();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
    server.closeIdleConnections();
  });
}

export async function listen(address: string, handle: RequestListener, env: NodeJS.ProcessEnv, life: Lifetime) {
  const { host, port } = parseListen(address);
  const server = createServer(handle, env);
  life.defer(() => drain(server));
  server.listen(host === null ? { port } : { host, port });
  await once(server, "listening");
}
