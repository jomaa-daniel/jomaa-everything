import { $, notify, action } from "./ui/dom.js";
import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";
import { JoinSession } from "./ui/accounts/join-session.js";

const signup = new JoinSession(createJsonClient(), new RequestScope());
const form = $("join-form"),
  name = $("username"),
  password = $("password"),
  confirmation = $("confirm");

function unavailable(error) {
  if (error && error.status !== 404) return notify(error.message);
  form.hidden = true;
  $("invalid").hidden = false;
}

function offer({ passwordLength }) {
  const { min, max } = passwordLength;
  $("password-min").textContent = min;
  Object.assign(password, { minLength: min, maxLength: max });
  form.hidden = false;
  name.focus();
}

function complete({ account, destinations }) {
  form.reset();
  form.hidden = true;
  $("done-username").textContent = account.username;
  $("join-title").textContent = "Account created";
  $("join-next").textContent = destinations.length
    ? `Choose where to sign in as ${account.username}.`
    : "Your account has no home access yet. Ask the hub owner to grant access.";
  async function enter(destination) {
    for (const button of choices) button.disabled = true;
    try {
      await signup.enter(destination);
    } catch (error) {
      notify(error.message);
      for (const button of choices) button.disabled = false;
    }
  }
  const choices = destinations.map((destination) => {
    const text = "Sign in to " + destination.name;
    return action(text, text, "primary-action", () => enter(destination));
  });
  $("join-destinations").replaceChildren(...choices);
  $("done").hidden = false;
  notify("");
}

window.addEventListener("hashchange", () => location.reload());
window.addEventListener("pagehide", () => signup.close());
window.addEventListener("pageshow", ({ persisted }) => {
  if (persisted && !form.hidden && !signup.current) unavailable();
});
name.oninput = () => (name.value = name.value.toLowerCase());
confirmation.oninput = password.oninput = () => confirmation.setCustomValidity("");
form.onsubmit = async (event) => {
  event.preventDefault();
  if (password.value !== confirmation.value) {
    confirmation.setCustomValidity("Passwords don't match.");
    return confirmation.reportValidity();
  }
  const button = event.submitter ?? form.querySelector("button");
  button.disabled = true;
  try {
    const result = await signup.claim(name.value, password.value);
    if (result) complete(result);
    else if (!signup.current) unavailable();
  } catch (error) {
    unavailable(error);
  } finally {
    button.disabled = false;
  }
};
void Promise.resolve(signup.check())
  .then((result) => (result ? offer(result) : unavailable()), unavailable)
  .finally(() => ($("page-loading").hidden = true));
