import type { IncomingMessage } from "node:http";
import { buffer } from "node:stream/consumers";

export class BodyLimitError extends Error {
  constructor() {
    super("request body too large");
  }
}

type State = { check?: () => void; bytes?: Promise<Buffer> };
const pending = new WeakMap<IncomingMessage, State>();
function state(req: IncomingMessage) {
  let current = pending.get(req);
  if (!current) {
    current = {};
    pending.set(req, current);
  }
  return current;
}

export function guardRequest(req: IncomingMessage, check: () => void) {
  state(req).check = check;
}
export function checkRequest(req: IncomingMessage) {
  pending.get(req)?.check?.();
}

async function* chunks(req: IncomingMessage, remaining: number) {
  for await (const block of req as AsyncIterable<Buffer>) {
    remaining -= block.byteLength;
    if (remaining < 0) throw new BodyLimitError();
    yield block;
  }
}

/** Authorization and the route consume the same bytes and enforce independent limits. */
export async function requestBody(req: IncomingMessage, limit: number) {
  const request = state(req);
  request.bytes ??= buffer(chunks(req, limit));
  const bytes = await request.bytes;
  if (bytes.byteLength > limit) throw new BodyLimitError();
  request.check?.();
  return bytes;
}
