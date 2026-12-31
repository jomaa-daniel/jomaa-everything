import type { SQLOutputValue } from "node:sqlite";
import { openStore, transaction } from "./database.js";
import type { DeviceIdentity } from "./layout/identity.js";

export class OrganizationError extends Error {}
export interface DeviceType {
  id: string;
  name: string;
  hue: number;
}

const tables = `
CREATE TABLE IF NOT EXISTS device_types (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, hue REAL NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS device_categories (
 device_key TEXT PRIMARY KEY, type_id TEXT REFERENCES device_types(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS device_groups (
 device_key TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY(device_key, group_id)
);`;

function typeRecord({ id, name, hue }: Record<string, SQLOutputValue>): DeviceType {
  if (typeof name === "string" && typeof hue === "number" && typeof id === "string") return { id, name, hue };
  throw new OrganizationError("Invalid stored device type");
}
function uniqueName(value: string, existing: DeviceType[], ignore?: string) {
  const name = value.trim();
  if (!name || name.length > 80) throw new OrganizationError("Name must contain 1 to 80 characters");
  const normalized = name.toLowerCase();
  if (existing.some((t) => t.id !== ignore && t.name.toLowerCase() === normalized))
    throw new OrganizationError("Type name already exists");
  return name;
}

export class Organization {
  readonly #db;
  constructor(path: string) {
    this.#db = openStore(path, tables);
  }
  types() {
    return this.#db.prepare("SELECT id, name, hue FROM device_types ORDER BY name").all().map(typeRecord);
  }
  requireType(id: string) {
    if (!this.#db.prepare("SELECT id FROM device_types WHERE id=?").get(id))
      throw new OrganizationError("Type not found");
  }
  createType(raw: string) {
    return transaction(this.#db, () => {
      const all = this.types(),
        name = uniqueName(raw, all);
      const prefix =
        name
          .toLowerCase()
          .normalize("NFKD")
          .match(/[a-z0-9]+/g)
          ?.join("-") || "type";
      let id = prefix;
      for (let n = 2; all.some((t) => t.id === id); n++) id = prefix + "-" + String(n);
      const angle = 137.508;
      let hue = (all.length * angle) % 360;
      while (all.some((t) => t.hue === hue)) hue = (hue + angle) % 360;
      this.#db.prepare("INSERT INTO device_types (name,hue,id) VALUES (?,?,?)").run(name, hue, id);
      return { name, id, hue };
    });
  }
  renameType(id: string, value: string) {
    transaction(this.#db, () => {
      this.requireType(id);
      const name = uniqueName(value, this.types(), id);
      this.#db.prepare("UPDATE device_types SET name = ? WHERE id = ?").run(name, id);
    });
  }
  deleteType(id: string) {
    const removed = this.#db.prepare("DELETE FROM device_types WHERE id = ?").run(id);
    if (!removed.changes) throw new OrganizationError("Type not found");
  }
  assignedType(device: DeviceIdentity) {
    const row = this.#db
      .prepare("SELECT id,name,hue FROM device_types JOIN device_categories ON id=type_id WHERE device_key=?")
      .get(device.toJSON());
    return row ? typeRecord(row) : null;
  }
  assign(device: DeviceIdentity, id: string | null) {
    transaction(this.#db, () => {
      if (id !== null) this.requireType(id);
      this.#db
        .prepare("INSERT OR REPLACE INTO device_categories (device_key,type_id) VALUES (?,?)")
        .run(device.toJSON(), id);
    });
  }
  groups(device: DeviceIdentity) {
    return this.#db
      .prepare("SELECT group_id FROM device_groups WHERE device_key = ? ORDER BY group_id")
      .all(device.toJSON())
      .map((row) => String(row["group_id"]));
  }
  #clear(key: string) {
    this.#db.prepare("DELETE FROM device_groups WHERE device_key = ?").run(key);
  }
  assignGroups(device: DeviceIdentity, groups: string[]) {
    transaction(this.#db, () => {
      const key = device.toJSON();
      this.#clear(key);
      const link = this.#db.prepare("INSERT INTO device_groups (group_id,device_key) VALUES (?,?)");
      for (const group of new Set(groups)) link.run(group, key);
    });
  }
  removeGroup(id: string) {
    this.#db.prepare("DELETE FROM device_groups WHERE group_id = ?").run(id);
  }
  removeDevice(device: DeviceIdentity) {
    transaction(this.#db, () => {
      const key = device.toJSON();
      this.#clear(key);
      this.#db.prepare("DELETE FROM device_categories WHERE device_key = ?").run(key);
    });
  }
  close() {
    this.#db.close();
  }
}
