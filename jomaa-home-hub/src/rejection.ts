/** Only these failures are safe to describe to the caller. */
export class Rejection extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  response() {
    return { error: this.message };
  }
}
