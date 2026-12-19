// Helpers shared by the tests.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Accounts } from "./accounts.js";
import { ownerPasswordTag } from "./api.js";

export const fanReport = {
  bootId: "abcdef0123456789",
  installId: "b".repeat(32),
  sequence: 0,
  appliedRevision: null,
  percentCurrent: 100,
  gpio: 15,
  frequencyHz: 25000,
  inverted: true,
};

/** Starts an owner session for the hub password, as signing in does. */
export function ownerSession(accounts: Accounts, password: string): string {
  return accounts.createOwnerSession(ownerPasswordTag(password));
}

/** Starts an HTTP server on a free loopback port. It doesn't keep the test process alive. */
export async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Reads a request body as JSON. */
export async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "null");
}
