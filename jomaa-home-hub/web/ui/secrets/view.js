import { $, element, action, notify, labeled, group } from "../dom.js";

function editor(file, { key, change, shown }, edit) {
  const field = labeled("input", `New value for ${key} in ${file.name}`, { value: change?.value ?? shown ?? "" });
  const keep = action(
    "Keep",
    "Keep the new value for " + key,
    "primary",
    edit(() => file.keep(key, field.value)),
  );
  const cancel = action(
    "Cancel",
    "Cancel editing " + key,
    "",
    edit(() => file.cancel()),
  );
  field.onkeydown = (event) => {
    if (event.key === "Enter") keep.click();
    if (event.key === "Escape") cancel.click();
  };
  queueMicrotask(() => field.focus());
  return [field, keep, cancel];
}

function entryRow(file, entry, controller, edit) {
  const { key, change, summary, shown } = entry;
  const row = group("li", "", element("span", key, "secret-key"));
  if (entry.editing) {
    row.append(...editor(file, entry, edit));
    return row;
  }
  const title = key + " in " + file.name;
  const value = element("span", undefined, "secret-value");
  row.append(value);
  if (change) {
    row.className = change.delete ? "pending-delete" : "pending";
    value.textContent = change.delete ? "Deleted when you save" : summary ? "Changed, not saved" : "Added, not saved";
  } else if (shown !== undefined) {
    value.classList.add("revealed");
    value.textContent = shown || "(empty)";
    if (file.canReveal(key))
      row.append(
        action(
          "Hide",
          "Hide " + title,
          "",
          edit(() => file.hide(key)),
        ),
      );
  } else {
    value.textContent = summary.hasValue ? summary.masked : "(empty)";
    if (file.canReveal(key)) row.append(action("Reveal", "Reveal " + title, "", () => controller.reveal(file, key)));
  }
  if (!change?.delete)
    row.append(
      action(
        "Edit",
        "Edit " + title,
        "",
        edit(() => file.edit(key)),
      ),
    );
  if (change)
    row.append(
      action(
        "Undo",
        "Undo the change to " + title,
        "",
        edit(() => file.undo(key)),
      ),
    );
  else
    row.append(
      action(
        "Delete",
        `Delete ${key} from ${file.name}`,
        "danger",
        edit(() => file.remove(key)),
      ),
    );
  return row;
}

function addForm(file, controller) {
  const key = labeled("input", "New key for " + file.name, {
    required: true,
    placeholder: "NEW_KEY",
    pattern: "[A-Z][A-Z0-9_]*",
    title: "Capital letters, digits and underscores, starting with a letter",
  });
  const value = labeled("input", "Value of the new key for " + file.name, { placeholder: "Value" });
  const add = labeled("button", "Add a key to " + file.name, { textContent: "Add key" });
  const form = group("form", "create-form", key, value, add);
  form.onsubmit = (event) => {
    event.preventDefault();
    const name = key.value.trim();
    if (!file.add(name, value.value)) return notify(`${name} is already in ${file.name}; use Edit.`);
    notify("");
    controller.refresh();
  };
  return form;
}

function section(file, controller) {
  const panel = group("section", "secret-file", element("h2", file.name));
  if (!file.exists) {
    panel.append(element("p", "This file does not exist on the server.", "muted"));
    return panel;
  }
  const edit = (apply) => () => {
    apply();
    controller.refresh();
  };
  const entries = file.entries;
  if (!entries.length) panel.append(element("p", "No keys yet.", "muted"));
  const list = group("ul", "management-list", ...entries.map((entry) => entryRow(file, entry, controller, edit)));
  const label = file.count ? `Save ${file.count} change${file.count === 1 ? "" : "s"}` : "Save";
  const save = action(label, "Save changes to " + file.name, "primary", () => controller.save(file));
  save.disabled = !file.count;
  const commands = group("div", "actions", save);
  if (file.count)
    commands.append(
      action(
        "Discard changes",
        "Discard changes to " + file.name,
        "",
        edit(() => file.discard()),
      ),
    );
  panel.append(list, addForm(file, controller), commands);
  return panel;
}

export class SecretView {
  #controller;
  #response;
  bind(controller) {
    this.#controller = controller;
    $("redeploy-button").onclick = () => controller.deploy();
    $("confirm-form").onsubmit = (event) => {
      event.preventDefault();
      this.#finish($("confirm-password").value);
    };
    $("confirm-cancel").onclick = $("confirm").oncancel = () => this.#finish(null);
  }
  #finish(value) {
    $("confirm-password").value = "";
    $("confirm").close();
    this.#response?.resolve(value);
    this.#response = undefined;
  }
  confirm(title) {
    $("confirm-title").textContent = title;
    $("confirm-password").value = "";
    this.#response = Promise.withResolvers();
    $("confirm").showModal();
    return this.#response.promise;
  }
  clear() {
    this.#finish(null);
    $("files").replaceChildren();
    $("redeploy").hidden = $("run-link").hidden = true;
    $("run-link").removeAttribute("href");
    this.progress("");
    notify("");
  }
  message = notify;
  saved(file) {
    notify(`Saved ${file.name}. Redeploy to apply the changes.`, true);
    $("redeploy").hidden = false;
  }
  starting() {
    $("redeploy-button").disabled = true;
  }
  started(run) {
    Object.assign($("run-link"), { href: run.url, hidden: false });
    notify("");
  }
  progress(textContent) {
    Object.assign($("run-status"), { textContent, className: "" });
  }
  completed(ok, reason) {
    this.progress(ok ? "The deploy finished." : `The deploy finished: ${reason}.`);
    $("run-status").className = ok ? "success" : "failure";
  }
  display(files, deploy, running) {
    $("files").replaceChildren(...Array.from(files, (file) => section(file, this.#controller)));
    $("redeploy-button").disabled = !deploy.available || running;
    $("redeploy-help").hidden = deploy.available;
  }
}
