import { MatterError } from "./nodes.js";
import { ServerError } from "@matter-server/ws-controller";
export async function call<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof DOMException || err instanceof MatterError) {
      throw err;
    }
    const message = err instanceof ServerError || err instanceof Error ? err.message : String(err);
    throw new MatterError(message, err);
  }
}
