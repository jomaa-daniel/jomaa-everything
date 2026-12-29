import { groups, types } from "./actions.js";

export const panels = {
  devices: { id: "devices", allowed: () => true },
  groups: { id: "groups", collection: groups, allowed: (access) => access.manage },
  types: { id: "types", collection: types, allowed: (access) => access.manage },
  imaging: { id: "imaging", allowed: (access) => access.health },
};

export const tabs = [panels.devices, panels.types, panels.groups, panels.imaging];
export const requestedTab = () => tabs.find((tab) => tab.id === location.hash.slice(1)) ?? panels.devices;

export class Workspace {
  constructor(controller, emptyFilters) {
    this.owner = controller;
    this.emptyFilters = emptyFilters;
    this.reset();
  }
  get device() {
    return this.owner.catalog.find(this.selected);
  }
  reset() {
    this.tab = requestedTab();
    this.search = "";
    this.filters = this.emptyFilters();
    this.selected = null;
    this.editorOpen = false;
    this.renaming = null;
    this.edit = null;
  }
  change(tab) {
    this.tab = tab.allowed(this.owner.access) ? tab : panels.devices;
  }
  visible() {
    if (!this.owner.access.health) this.filters.status = null;
    const rows = this.owner.catalog.visible(this.search, this.filters);
    if (!rows.some((row) => row.key === this.selected)) this.select(rows[0]?.key ?? null);
    return rows;
  }
  select(key, open = false) {
    if (key !== this.selected) this.renaming = null;
    this.selected = key;
    this.editorOpen = open;
  }
  close() {
    this.editorOpen = false;
    this.renaming = null;
  }
  get canRename() {
    return !!this.device?.profile.canRename(this.owner.access);
  }
  rename() {
    if (!this.owner.locked && this.canRename) this.renaming = { key: this.selected, value: this.device.name };
  }
  renameChange(name) {
    if (this.owner.locked || !this.canRename || this.renaming?.key !== this.selected) return;
    return this.device.profile.rename(this.device, name);
  }
  begin(collection, item) {
    if (this.owner.locked) return;
    this.edit = { collection, id: item.id, value: item.name };
  }
  finish(edit) {
    if (edit === this.edit) this.edit = null;
    if (edit === this.renaming) this.renaming = null;
  }
  clearFilters() {
    this.filters = this.emptyFilters();
  }
}
