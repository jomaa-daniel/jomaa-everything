import { $, element, restoreFocus, action } from "../dom.js";
import { types, groups } from "./actions.js";
import { deviceCount } from "./labels.js";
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
        const save = action("Save", "Save " + kind + " " + item.name, "primary", () =>
          update(collection.rename(item.id, input.value), edit, key + ":rename"),
        );
        save.id = key + ":save";
        const cancel = Object.assign(element("button", "Cancel", "quiet"), {
          id: key + ":cancel",
          onclick: cancelRename,
        });
        input.onkeydown = (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          save.click();
        };
        row.append(input);
        actions.append(save, cancel);
      } else {
        const title = element("span", item.name, "item-name");
        const details = element("span", deviceCount(usedBy), "item-meta");
        row.append(title, details);
        const rename = action("Rename", "Rename " + kind + " " + item.name, "quiet", () => {
          workspace.begin(collection, item);
          renderList(collection);
          setBusy();
          const field = $(key + ":name");
          field.focus();
          field.select();
        });
        rename.id = key + ":rename";
        const remove = action("Delete", "Delete " + kind + " " + item.name, "quiet danger", () => {
          if (confirm("Delete " + item.name + "? " + collection.warning))
            void update(collection.remove(item.id), edit, rename.id);
        });
        remove.id = key + ":delete";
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
