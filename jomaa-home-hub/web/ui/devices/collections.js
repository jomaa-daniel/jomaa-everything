import { $, element, restoreFocus } from "../dom.js";
import { types, groups } from "./actions.js";
import { plural } from "./labels.js";
export function collections({ controller, workspace, update, setBusy }) {
  function renderList(collection) {
    const kind = collection.name;
    const values = collection.list(controller.catalog);
    const edit = workspace.edit;

    const list = $(kind + "-list");
    list.replaceChildren();
    for (const item of values) {
      const key = `${kind}:${item.id}`;
      const usedBy = controller.catalog.devices.filter((device) => collection.uses(item, device)).length;
      const row = element("li");
      const actions = element("div", undefined, "row-actions");
      if (collection === types) {
        const swatch = element("span", undefined, "type-swatch");
        swatch.style.setProperty("--type-hue", item.hue);
        row.append(swatch);
      }
      if (edit?.collection === collection && edit.id === item.id) {
        row.classList.add("editing");
        const input = element("input");
        input.id = key + ":name";
        input.value = edit.value;
        input.maxLength = 80;
        input.setAttribute("aria-label", `Rename ${kind} ${item.name}`);
        input.addEventListener("input", () => (edit.value = input.value));
        const save = element("button", "Save", "primary");
        save.id = key + ":save";
        save.setAttribute("aria-label", `Save ${kind} ${item.name}`);
        save.addEventListener("click", () => update(collection.rename(item.id, input.value), edit, key + ":rename"));
        const cancel = element("button", "Cancel", "quiet");
        cancel.id = key + ":cancel";
        cancel.addEventListener("click", cancelRename);
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save.click();
          }
        });
        row.append(input);
        actions.append(save, cancel);
      } else {
        row.append(element("span", item.name, "item-name"), element("span", plural(usedBy, "device"), "item-meta"));
        const rename = element("button", "Rename", "quiet");
        rename.id = key + ":rename";
        rename.setAttribute("aria-label", `Rename ${kind} ${item.name}`);
        rename.addEventListener("click", () => {
          workspace.begin(collection, item);
          renderList(collection);
          setBusy();
          $(key + ":name").focus();
          $(key + ":name").select();
        });
        const remove = element("button", "Delete", "quiet danger");
        remove.id = key + ":delete";
        remove.setAttribute("aria-label", `Delete ${kind} ${item.name}`);
        remove.addEventListener("click", () => {
          if (confirm(`Delete ${item.name}? ${collection.warning}`))
            void update(collection.remove(item.id), edit, key + ":rename");
        });
        actions.append(rename, remove);
      }
      row.append(actions);
      list.append(row);
    }
    $(kind + "s-empty").hidden = values.length > 0;
  }

  function render() {
    for (const collection of [types, groups]) {
      $(collection.name + "-count").textContent = collection.list(controller.catalog).length;
      renderList(collection);
    }
  }
  function cancelRename() {
    const edit = workspace.edit;
    if (controller.pending || !edit) return;
    workspace.finish(edit);
    render();
    setBusy();
    restoreFocus(`${edit.collection.name}:${edit.id}:rename`);
  }
  for (const collection of [types, groups]) {
    const input = $(collection.name + "-name");
    $(collection.name + "-create").onsubmit = async (event) => {
      event.preventDefault();
      if (await update(collection.create(input.value))) {
        input.value = "";
        input.focus();
      }
    };
  }
  return { render, cancelRename };
}
