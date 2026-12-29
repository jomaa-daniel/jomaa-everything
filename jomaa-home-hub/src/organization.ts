import type { DeviceIdentity } from "./layout/identity.js";
import { openStore, transaction } from "./database.js";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

export class OrganizationError extends Error {}
export interface DeviceType {
  id: string;
  name: string;
  hue: number;
}

const schema = `      CREATE TABLE IF NOT EXISTS device_types (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, hue REAL NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS device_categories (device_key TEXT PRIMARY KEY, type_id TEXT REFERENCES device_types(id) ON DELETE SET NULL);
      CREATE TABLE IF NOT EXISTS device_groups (device_key TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY(device_key, group_id));`;

function decodeType(row: Record<string, SQLOutputValue>): DeviceType {
  const id = row["id"],
    name = row["name"],
    hue = row["hue"];
  if (typeof id !== "string" || typeof name !== "string" || typeof hue !== "number")
    throw new OrganizationError("Invalid stored device type");
  return { id, name, hue };
}

/** All names are unique ignoring case. Renaming keeps the original id and hue. */
class DeviceTypes {
  constructor(private readonly db: DatabaseSync) {}
  all() {
    return this.db.prepare("SELECT id,name,hue FROM device_types ORDER BY name").all().map(decodeType);
  }
  require(id: string) {
    if (!this.db.prepare("SELECT 1 FROM device_types WHERE id=?").get(id))
      throw new OrganizationError("Type not found");
  }
  #name(value: string, others: DeviceType[]) {
    const name = value.trim();
    if (!name || name.length > 80) throw new OrganizationError("Name must contain 1 to 80 characters");
    if (others.some((type) => type.name.toLowerCase() === name.toLowerCase()))
      throw new OrganizationError("Type name already exists");
    return name;
  }
  create(value: string) {
    const types = this.all();
    const name = this.#name(value, types);
    const stem =
      name
        .toLowerCase()
        .normalize("NFKD")
        .match(/[a-z0-9]+/g)
        ?.join("-") || "type";
    const ids = new Set(types.map((item) => item.id)),
      palette = new Set(types.map((item) => item.hue));
    let id = stem,
      position = 2;
    while (ids.has(id)) id = `${stem}-${position++}`;
    const step = 137.508;
    let hue = (types.length * step) % 360;
    while (palette.has(hue)) hue = (hue + step) % 360;
    this.db.prepare("INSERT INTO device_types VALUES (?, ?, ?)").run(id, name, hue);
    return { id, name, hue };
  }

  rename(id: string, value: string) {
    this.require(id);
    const name = this.#name(
      value,
      this.all().filter((type) => type.id !== id),
    );
    this.db.prepare("UPDATE device_types SET name=? WHERE id=?").run(name, id);
  }
  remove(id: string) {
    if (!this.db.prepare("DELETE FROM device_types WHERE id=?").run(id).changes)
      throw new OrganizationError("Type not found");
  }
}

/** Type assignment and the membership of devices without controllable endpoints. */
export class Organization {
  readonly #db: DatabaseSync;
  readonly #types: DeviceTypes;
  constructor(path: string) {
    this.#db = openStore(path, schema);
    this.#types = new DeviceTypes(this.#db);
  }
  types() {
    return this.#types.all();
  }
  createType(name: string) {
    return transaction(this.#db, () => this.#types.create(name));
  }
  renameType(id: string, name: string) {
    transaction(this.#db, () => {
      this.#types.rename(id, name);
    });
  }
  deleteType(id: string) {
    this.#types.remove(id);
  }

  assignedType(key: DeviceIdentity) {
    const row = this.#db
      .prepare(
        `SELECT t.id,t.name,t.hue FROM device_categories c JOIN device_types t ON t.id=c.type_id WHERE c.device_key=?`,
      )
      .get(key.toJSON());
    return row ? decodeType(row) : null;
  }
  assign(key: DeviceIdentity, typeId: string | null) {
    transaction(this.#db, () => {
      if (typeId !== null) this.#types.require(typeId);
      this.#db
        .prepare(
          `INSERT INTO device_categories VALUES(?,?) ON CONFLICT(device_key) DO UPDATE SET type_id=excluded.type_id`,
        )
        .run(key.toJSON(), typeId);
    });
  }
  groups(key: DeviceIdentity) {
    const rows = this.#db
      .prepare("SELECT group_id FROM device_groups WHERE device_key=? ORDER BY group_id")
      .iterate(key.toJSON());
    return Array.from(rows, (entry) => String(entry["group_id"]));
  }
  #clearGroups(key: DeviceIdentity) {
    this.#db.prepare("DELETE FROM device_groups WHERE device_key=?").run(key.toJSON());
  }
  assignGroups(key: DeviceIdentity, ids: string[]) {
    transaction(this.#db, () => {
      this.#clearGroups(key);
      const insert = this.#db.prepare("INSERT INTO device_groups VALUES (?,?)");
      for (const id of new Set(ids)) insert.run(key.toJSON(), id);
    });
  }
  removeGroup(id: string) {
    this.#db.prepare("DELETE FROM device_groups WHERE group_id=?").run(id);
  }
  removeDevice(key: DeviceIdentity) {
    transaction(this.#db, () => {
      this.#db.prepare("DELETE FROM device_categories WHERE device_key=?").run(key.toJSON());
      this.#clearGroups(key);
    });
  }
  close() {
    this.#db.close();
  }
}
