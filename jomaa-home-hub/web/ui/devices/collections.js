import { $, element, group, action, labeled, restoreFocus } from "../dom.js";
import { types, groups } from "./actions.js";
import { deviceCount } from "./labels.js";

const rowId = (collection, id) => collection.name + ":" + id;
export function collections({ controller, workspace, update, setBusy }) {
  function cancelRename() {
    const edit = workspace.edit;
    if (!edit || controller.pending) return;
    workspace.finish(edit);
    render();
    restoreFocus(rowId(edit.collection, edit.id) + ":rename");
  }
  function row(collection, item) {
    const key = rowId(collection, item.id);
    const title = collection.name + " " + item.name;
    const line = element("li");
    if (collection === types) {
      const swatch = element("span", undefined, "type-swatch");
      swatch.style.setProperty("--type-hue", item.hue);
      line.append(swatch);
    }
    const edit = workspace.edit;
    if (edit?.collection === collection && edit.id === item.id) {
      line.className = "editing";
      const input = labeled("input", "Rename " + title, { id: key + ":name", value: edit.value, maxLength: 80 });
      input.oninput = () => (edit.value = input.value);
      const save = action("Save", "Save " + title, "primary", () =>
        update(collection.rename(item.id, input.value), edit, key + ":rename"),
      );
      save.id = key + ":save";
      const cancel = Object.assign(element("button", "Cancel", "quiet"), {
        id: key + ":cancel",
        onclick: cancelRename,
      });
      input.onkeydown = (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save.click();
        }
      };
      line.append(input, group("div", "row-actions", save, cancel));
      return line;
    }
    const count = controller.catalog.devices.filter((device) => collection.uses(item, device)).length;
    const rename = action("Rename", "Rename " + title, "quiet", () => {
      workspace.begin(collection, item);
      render();
      const field = $(key + ":name");
      field?.focus();
      field?.select();
    });
    const remove = action("Delete", "Delete " + title, "quiet danger", () => {
      if (confirm("Delete " + item.name + "? " + collection.warning))
        void update(collection.remove(item.id), edit, rename.id);
    });
    rename.id = key + ":rename";
    remove.id = key + ":delete";
    line.append(
      element("span", item.name, "item-name"),
      element("span", deviceCount(count), "item-meta"),
      group("div", "row-actions", rename, remove),
    );
    return line;
  }
  const lists = [types, groups].map((collection) => {
    const { name } = collection;
    const input = $(name + "-name");
    $(name + "-create").onsubmit = async (event) => {
      event.preventDefault();
      if (!(await update(collection.create(input.value)))) return;
      input.value = "";
      input.focus();
    };
    return () => {
      const values = collection.list(controller.catalog);
      $(name + "-count").textContent = values.length;
      $(name + "s-empty").hidden = !!values.length;
      $(name + "-list").replaceChildren(...values.map((item) => row(collection, item)));
    };
  });
  function render() {
    for (const show of lists) show();
    setBusy();
  }
  return { render, cancelRename };
}
