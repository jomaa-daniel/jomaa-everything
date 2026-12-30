export const HUB_TIMEOUT = "The hub took too long to respond.";
export const HUB_UNREACHABLE = "Can't reach the hub. Check your connection.";

export const isAuthError = (error) => [401, 403].includes(error?.status);

export const serverDetail = (error) =>
  Object.hasOwn(error, "detail") ? error.detail : error.message;

function unavailable(text, status) {
  if (status === 429)
    return { text, reason: "too many requests, try again shortly" };
  return {
    text,
    reason: isAuthError({ status }) ? "access refused" : "not responding",
  };
}

// Driver failures cross the hub API as "govee <path>: HTTP <status>: <detail>".
export function reportedFailure(text) {
  const status = /^govee [^:]+: HTTP (\d+):/.exec(text)?.[1];
  return unavailable(text, Number(status));
}

export function requestFailure(error) {
  if (error instanceof TypeError)
    return { text: HUB_UNREACHABLE, reason: "can't reach the hub" };
  if (error?.name === "TimeoutError")
    return { text: HUB_TIMEOUT, reason: "the hub took too long" };
  if (error instanceof SyntaxError)
    return unavailable("The hub sent an unexpected response.");
  const status = error?.status;
  if (!Number.isInteger(status)) return unavailable("Something went wrong.");
  const detail = serverDetail(error);
  if (!detail)
    return unavailable(`The hub answered with HTTP ${status}.`, status);
  const sentence = detail.charAt(0).toUpperCase() + detail.slice(1);
  return unavailable(
    /[.!?]$/.test(sentence) ? sentence : sentence + ".",
    status,
  );
}
