/** Limits are checked as bytes arrive, including responses with no length header. */
export async function transfer(
  response: Response,
  maximum: number,
  onLimit: () => Error,
  accept: (chunk: Uint8Array) => Promise<void> | void,
) {
  if (!response.body) return;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let received = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) return;
      received += result.value.byteLength;
      if (received > maximum) throw onLimit();
      await accept(result.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
