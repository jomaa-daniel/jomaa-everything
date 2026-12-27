export const HUB_TIMEOUT = "The hub took too long to respond.";
export const HUB_UNREACHABLE = "Can't reach the hub. Check your connection.";
const BAD_RESPONSE = "The hub sent an unexpected response.";

function describeError(error) {
  if (error?.name === "TimeoutError") return HUB_TIMEOUT;
  if (error instanceof TypeError) return HUB_UNREACHABLE;
  if (error?.name === "BadResponse" || error instanceof SyntaxError)
    return BAD_RESPONSE;
  if (typeof error?.status === "number") {
    const text = error.message;
    if (!text || text === "Request failed")
      return `The hub answered with HTTP ${error.status}.`;
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
  }
  return "Something went wrong.";
}

const isAuthError = (error) => error?.status === 401 || error?.status === 403;

export { describeError, isAuthError };
