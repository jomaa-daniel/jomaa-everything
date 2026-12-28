import { MatterError } from "./nodes.js";
import { errorMessage } from "../device.js";

/** Preserve cancellation and translate external failures for the HTTP layer. */
export function call<T>(operation: Promise<T>) {
  return operation.catch((reason: unknown) => {
    if (reason instanceof MatterError || reason instanceof DOMException) throw reason;
    throw new MatterError(errorMessage(reason), reason);
  });
}
