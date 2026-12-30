import { groups, types, assign } from "./actions.js";

const organization = (access) => access.manage;
export const panels = {
  devices: { id: "devices", allowed: () => true },
  types: { id: "types", collection: types, allowed: organization },
  groups: { id: "groups", collection: groups, allowed: organization },
  imaging: { id: "imaging", allowed: (access) => access.health },
};
export const tabs = Object.values(panels);
export function requestedTab() {
  const section = location.hash.slice(1);
  return tabs.find(({ id }) => id === section) ?? panels.devices;
}

export class Workspace {
  #controller;
  #empty;
  constructor(controller, emptyFilters) {
    this.#controller = controller;
    this.#empty = emptyFilters;
    this.reset();
  }
  reset() {
    this.clearFilters();
    this.search = "";
    this.edit = null;
    this.selected = null;
    this.close();
    this.tab = requestedTab();
  }
  clearFilters() {
    this.filters = this.#empty();
  }
  get available() {
    return tabs.filter((tab) => tab.allowed(this.#controller.access));
  }
  destination(tab, key) {
    const choices = this.available;
    const index = choices.indexOf(tab);
    if (index < 0) return;
    if (key === "Home") return choices[0];
    if (key === "End") return choices.at(-1);
    if (key === "ArrowLeft") return choices.at(index - 1);
    if (key === "ArrowRight") return choices[(index + 1) % choices.length];
  }
  change(tab) {
    this.tab = this.available.includes(tab) ? tab : panels.devices;
  }
  get device() {
    return this.#controller.catalog.find(this.selected);
  }
  visible() {
    const { access, catalog } = this.#controller;
    if (!access.health) this.filters.status = null;
    const rows = catalog.visible(this.search, this.filters);
    if (!rows.includes(this.device)) this.select(rows[0]?.key ?? null);
    return rows;
  }
  select(key, open = false) {
    if (this.selected !== key) this.close();
    this.selected = key;
    this.editorOpen = open;
  }
  close() {
    this.renaming = null;
    this.editorOpen = false;
  }
  get canRename() {
    return this.device?.profile.canRename(this.#controller.access) ?? false;
  }
  rename() {
    if (this.#controller.locked || !this.canRename) return;
    const { key, name } = this.device;
    this.renaming = { key, value: name };
  }
  renameChange(name) {
    const device = this.device;
    if (!this.canRename || this.#controller.locked || device.key !== this.renaming?.key) return;
    return device.profile.rename(device, name);
  }
  assignment(device, groups) {
    if (this.#controller.locked || !this.#controller.access.manage || device !== this.device) return;
    return assign(
      device,
      groups.map((group) => group.id),
    );
  }
  begin(collection, item) {
    if (!this.#controller.locked && collection.list(this.#controller.catalog).includes(item))
      this.edit = { collection, id: item.id, value: item.name };
  }
  finish(draft) {
    if (draft === this.renaming) this.renaming = null;
    if (draft === this.edit) this.edit = null;
  }
}
