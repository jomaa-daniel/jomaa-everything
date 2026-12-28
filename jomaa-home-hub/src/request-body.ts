import type { IncomingMessage } from "node:http";

export class BodyLimitError extends Error {
  constructor() {
    super("request body too large");
  }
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
  return body;
}
