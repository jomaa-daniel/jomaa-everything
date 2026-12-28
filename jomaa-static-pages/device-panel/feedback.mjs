export const HUB_TIMEOUT = "The hub took too long to respond.";
export const HUB_UNREACHABLE = "Can't reach the hub. Check your connection.";

export const isAuthError = (error) => [401, 403].includes(error?.status);

export function describeError(error) {
  if (error instanceof SyntaxError)
    return "The hub sent an unexpected response.";
  if (error instanceof TypeError) return HUB_UNREACHABLE;
  if (error?.name === "TimeoutError") return HUB_TIMEOUT;
  if (!Number.isInteger(error?.status)) return "Something went wrong.";
  const detail = error.message;
  if (!detail || detail === "Request failed")
    return "The hub answered with HTTP " + error.status + ".";
  const sentence = detail.replace(/^./, (c) => c.toUpperCase());
  return /[.!?]$/.test(sentence) ? sentence : sentence + ".";
}
