import type { IncomingMessage } from "node:http";

export class BodyLimitError extends Error {
  constructor() {
    super("request body too large");
  }
}

/** A session can expire while the caller uploads data or waits for another edit. */
const access = new WeakMap<IncomingMessage, () => void>();
export function guardRequest(request: IncomingMessage, check: () => void) {
  access.set(request, check);
}
export function checkRequest(request: IncomingMessage) {
  access.get(request)?.();
}

const reads = new WeakMap<IncomingMessage, Promise<Buffer>>();

async function consume(request: IncomingMessage, max: number) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const data of request as AsyncIterable<Buffer>) {
    length += data.length;
    if (length > max) throw new BodyLimitError();
    chunks.push(data);
  }
  return Buffer.concat(chunks, length);
}

/** Delegation and the endpoint share a read. Each enforces its own byte budget. */
export async function requestBody(request: IncomingMessage, max: number) {
  let pending = reads.get(request);
  if (!pending) {
    pending = consume(request, max);
    reads.set(request, pending);
  }
  const body = await pending;
  if (body.length > max) throw new BodyLimitError();
  checkRequest(request);
  return body;
}
