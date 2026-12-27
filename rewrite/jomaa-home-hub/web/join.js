import { $, notify } from "/home/accounts.js";
import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";
import { JoinSession } from "./ui/accounts/join-session.js";

const signup = new JoinSession(createJsonClient(), new RequestScope());
const form = $("join-form");
const password = $("password");
const confirmation = $("confirm");
function invalid() {
  form.hidden = true;
  $("invalid").hidden = false;
}
function failed(reason) {
  if (reason.status === 404) invalid();
  else notify(reason.message);
}
async function start() {
  try {
    const result = await signup.check();
    if (!result) return invalid();
    const { min, max } = result.passwordLength;
    $("password-min").textContent = min;
    password.minLength = min;
    password.maxLength = max;
    form.hidden = false;
    $("username").focus();
  } catch (reason) {
    failed(reason);
  } finally {
    $("page-loading").hidden = true;
  }
}
function complete({ account, destinations }) {
  form.reset();
  form.hidden = true;
  $("done-username").textContent = account.username;
  $("join-title").textContent = "Account created";
  $("join-next").textContent = destinations.length
    ? `Choose where to sign in as ${account.username}.`
    : "Your account has no home access yet. Ask the hub owner to grant access.";
  const choices = destinations.map((destination) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary-action";
    button.textContent = "Sign in to " + destination.name;
    button.onclick = async () => {
      for (const action of choices) action.disabled = true;
      try {
        await signup.enter(destination);
      } catch (reason) {
        notify(reason.message);
        for (const action of choices) action.disabled = false;
      }
    };
    return button;
  });
  $("join-destinations").replaceChildren(...choices);
  $("done").hidden = false;
  notify("");
}
window.addEventListener("hashchange", () => location.reload());
window.addEventListener("pagehide", () => signup.close());
$("username").oninput = (event) => {
  event.target.value = event.target.value.toLowerCase();
};
confirmation.oninput = () => confirmation.setCustomValidity("");
form.onsubmit = async (event) => {
  event.preventDefault();
  if (password.value !== confirmation.value) {
    confirmation.setCustomValidity("Passwords don't match.");
    confirmation.reportValidity();
    return;
  }
  const button = event.submitter;
  button.disabled = true;
  try {
    const result = await signup.claim($("username").value, password.value);
    if (result) complete(result);
  } catch (reason) {
    failed(reason);
  } finally {
    button.disabled = false;
  }
};
void start();
