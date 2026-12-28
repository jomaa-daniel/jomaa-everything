import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as tls } from "node:https";
import { readFileSync } from "node:fs";
import { runtime } from "../runtime-settings.js";
import { parseListen } from "../config.js";
import type { Lifetime } from "./lifetime.js";

async function drain(server: Server) {
  const timeout = setTimeout(() => {
    server.closeAllConnections();
  }, runtime.closeTimeoutMs);
  timeout.unref();
  try {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeIdleConnections();
    });
  } finally {
    clearTimeout(timeout);
  }
}

export async function listen(address: string, handle: RequestListener, env: NodeJS.ProcessEnv, life: Lifetime) {
  const { host, port } = parseListen(address);
  const cert = env["HUB_TLS_CERT"],
    key = env["HUB_TLS_KEY"];
  if (Boolean(cert) !== Boolean(key)) throw new Error("set both HUB_TLS_CERT and HUB_TLS_KEY");
  const options = { requestTimeout: runtime.requestTimeoutMs, headersTimeout: runtime.headersTimeoutMs };
  const server =
    cert && key
      ? tls({ ...options, cert: readFileSync(cert), key: readFileSync(key), minVersion: "TLSv1.2" }, handle)
      : createServer(options, handle);
  life.defer(() => drain(server));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(host === null ? { port } : { host, port }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
