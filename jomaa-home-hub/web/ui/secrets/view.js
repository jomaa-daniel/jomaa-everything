import { $, element, action, notify } from "../dom.js";

export class SecretView {
  #controller;
  #cancel;
  bind(controller) {
    this.#controller = controller;
    $("redeploy-button").onclick = () => controller.deploy();
  }
  clear() {
    this.#cancel?.();
    $("files").replaceChildren();
    $("redeploy").hidden = true;
    $("run-link").hidden = true;
    $("run-link").removeAttribute("href");
    this.progress("");
    notify("");
  }
  confirm(title) {
    const dialog = $("confirm");
    const field = $("confirm-password");
    $("confirm-title").textContent = title;
    field.value = "";
    return new Promise((resolve) => {
      const finish = (value) => {
        field.value = "";
        this.#cancel = null;
        $("confirm-form").onsubmit = $("confirm-cancel").onclick = dialog.oncancel = null;
        if (dialog.open) dialog.close();
        resolve(value);
      };
      this.#cancel = () => finish(null);
      $("confirm-form").onsubmit = (event) => {
        event.preventDefault();
        finish(field.value);
      };
      $("confirm-cancel").onclick = dialog.oncancel = this.#cancel;
      dialog.showModal();
    });
  }
  message(text) {
    notify(text);
  }
  saved(file) {
    notify(`Saved ${file.name}. Redeploy to apply the changes.`, true);
    $("redeploy").hidden = false;
  }
  starting() {
    $("redeploy-button").disabled = true;
  }
  started(run) {
    $("run-link").href = run.url;
    $("run-link").hidden = false;
    notify("");
  }
  progress(text) {
    $("run-status").textContent = text;
    $("run-status").className = "";
  }
  completed(ok, reason) {
    this.progress(ok ? "The deploy finished." : `The deploy finished: ${reason}.`);
    $("run-status").className = ok ? "success" : "failure";
  }
  display(files, deploy, running) {
    $("files").replaceChildren(...Array.from(files, (file) => this.#section(file)));
    $("redeploy-button").disabled = !deploy.available || running;
    $("redeploy-help").hidden = deploy.available;
  }
  #local(command) {
    return () => {
      command();
      this.#controller.refresh();
    };
  }
  #editor(file, { key, shown, change }) {
    const input = element("input");
    input.setAttribute("aria-label", `New value for ${key} in ${file.name}`);
    input.value = change?.value ?? shown ?? "";
    const keep = this.#local(() => file.keep(key, input.value));
    const cancel = this.#local(() => file.cancel());
    input.onkeydown = (event) => {
      if (event.key === "Enter") keep();
      if (event.key === "Escape") cancel();
    };
    queueMicrotask(() => input.focus());
    return [
      input,
      action("Keep", `Keep the new value for ${key}`, "primary", keep),
      action("Cancel", "Cancel editing " + key, "", cancel),
    ];
  }
  #row(file, entry) {
    const { key, shown, summary, change, editing } = entry;
    const item = element("li");
    item.append(element("span", key, "secret-key"));
    if (editing) {
      item.append(...this.#editor(file, entry));
      return item;
    }
    const value = element("span", undefined, "secret-value");
    if (change?.delete) {
      item.className = "pending-delete";
      value.textContent = "Deleted when you save";
    } else if (change) {
      item.className = "pending";
      value.textContent = summary ? "Changed, not saved" : "Added, not saved";
    } else if (shown !== undefined) {
      value.classList.add("revealed");
      value.textContent = shown || "(empty)";
    } else value.textContent = summary.hasValue ? summary.masked : "(empty)";
    item.append(value);
    const title = `${key} in ${file.name}`;
    if (file.canReveal(key)) {
      item.append(
        shown === undefined
          ? action("Reveal", "Reveal " + title, "", () => this.#controller.reveal(file, key))
          : action(
              "Hide",
              "Hide " + title,
              "",
              this.#local(() => file.hide(key)),
            ),
      );
    }
    if (!change?.delete)
      item.append(
        action(
          "Edit",
          "Edit " + title,
          "",
          this.#local(() => file.edit(key)),
        ),
      );
    item.append(
      change
        ? action(
            "Undo",
            "Undo the change to " + title,
            "",
            this.#local(() => file.undo(key)),
          )
        : action(
            "Delete",
            `Delete ${key} from ${file.name}`,
            "danger",
            this.#local(() => file.remove(key)),
          ),
    );
    return item;
  }
  #add(file) {
    const form = element("form", undefined, "create-form");
    const key = element("input");
    key.required = true;
    key.placeholder = "NEW_KEY";
    key.pattern = "[A-Z][A-Z0-9_]*";
    key.title = "Capital letters, digits and underscores, starting with a letter";
    key.setAttribute("aria-label", "New key for " + file.name);
    const value = element("input");
    value.placeholder = "Value";
    value.setAttribute("aria-label", "Value of the new key for " + file.name);
    const add = element("button", "Add key");
    add.setAttribute("aria-label", "Add a key to " + file.name);
    form.append(key, value, add);
    form.onsubmit = (event) => {
      event.preventDefault();
      const name = key.value.trim();
      if (!file.add(name, value.value)) {
        notify(`${name} is already in ${file.name}; use Edit.`);
        return;
      }
      notify("");
      this.#controller.refresh();
    };
    return form;
  }
  #section(file) {
    const section = element("section", undefined, "secret-file");
    section.append(element("h2", file.name));
    if (!file.exists) {
      section.append(element("p", "This file does not exist on the server.", "muted"));
      return section;
    }
    const list = element("ul", undefined, "management-list");
    const entries = file.entries;
    list.append(...entries.map((entry) => this.#row(file, entry)));
    if (!entries.length) section.append(element("p", "No keys yet.", "muted"));
    const actions = element("div", undefined, "actions");
    const count = file.count;
    const label = count ? `Save ${count} change${count === 1 ? "" : "s"}` : "Save";
    const save = action(label, "Save changes to " + file.name, "primary", () => this.#controller.save(file));
    save.disabled = !count;
    actions.append(save);
    if (count)
      actions.append(
        action(
          "Discard changes",
          "Discard changes to " + file.name,
          "",
          this.#local(() => file.discard()),
        ),
      );
    section.append(list, this.#add(file), actions);
    return section;
  }
}
