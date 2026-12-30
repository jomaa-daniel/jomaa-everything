/** Limits are checked as bytes arrive, including responses with no length header. */
export async function transfer(
  response: Response,
  maximum: number,
  onLimit: () => Error,
  accept: (chunk: Uint8Array) => Promise<void> | void,
) {
  const stream = response.body;
  if (!stream) return;
  let remaining = maximum;
  for await (const part of stream as ReadableStream<Uint8Array>) {
    remaining -= part.byteLength;
    if (remaining < 0) throw onLimit();
    await accept(part);
  }
}
