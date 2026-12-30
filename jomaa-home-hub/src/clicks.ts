import { openStore } from "./database.js";
export class Clicks {
  readonly #db;
  readonly #increment;
  readonly #totals;
  constructor(path: string) {
    this.#db = openStore(
      path,
      "CREATE TABLE IF NOT EXISTS page_clicks (path TEXT PRIMARY KEY, clicks INTEGER NOT NULL)",
    );
    this.#increment = this.#db.prepare(
      "INSERT INTO page_clicks (path,clicks) VALUES (?,1) ON CONFLICT(path) DO UPDATE SET clicks=clicks+1",
    );
    this.#totals = this.#db.prepare("SELECT path, clicks FROM page_clicks");
  }
  record(path: string) {
    this.#increment.run(path);
  }
  counts() {
    const result = new Map<string, number>();
    for (const row of this.#totals.iterate()) {
      const path = row["path"],
        score = row["clicks"];
      if (typeof path === "string" && typeof score === "number") result.set(path, score);
    }
    return result;
  }
  close() {
    this.#db.close();
  }
}
