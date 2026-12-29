import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { parseJson } from "../json.js";
import { ImageVerification } from "./verification.js";
import {
  PicoError,
  terminal,
  type FlashRequest,
  type PicoImager,
  type PicoTarget,
  type PicoInventoryTarget,
} from "./types.js";

/** Owns persisted runs. Request credentials never enter a run. */
export class ImageHistory {
  #runs = new Map<string, ImageVerification>();
  constructor(
    private readonly path: string | null,
    private readonly limit: number,
  ) {
    if (path === null) return;
    try {
      const entries = parseJson(readFileSync(path, "utf8"));
      if (!Array.isArray(entries)) throw new Error("Invalid stored imaging runs");
      for (const entry of entries) {
        const run = ImageVerification.restore(entry);
        if (this.#runs.has(run.id)) throw new Error("Duplicate imaging run");
        this.#runs.set(run.id, run);
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    this.#flush();
  }

  begin(targetId: string, request: FlashRequest, imager: PicoImager) {
    const run = ImageVerification.begin(targetId, request);
    this.#runs.set(run.id, run);
    try {
      this.#flush();
    } catch (error) {
      this.#runs.delete(run.id);
      throw error;
    }
    const snapshot = run.snapshot();
    const completion = run.flash(imager, request, () => {
      this.#flush();
    });
    return { snapshot, completion };
  }
  get(id: string) {
    const run = this.#runs.get(id);
    if (!run) throw new PicoError(404, "Imaging run not found");
    return run.snapshot();
  }
  inventory(targets: PicoTarget[], pollMilliseconds: number) {
    const runs = Array.from(this.#runs.values(), (run) => run.snapshot()).reverse();
    const items: PicoInventoryTarget[] = targets.map((target) => ({
      ...target,
      history: runs
        .filter((run) => run.targetId === target.id || run.runtimeTargetId === target.id)
        .slice(0, this.limit)
        .map(({ id, createdAt, status, features }) => ({ id, createdAt, status, features: [...features] })),
    }));
    return { targets: items, activeRunId: runs.find((r) => !terminal(r.status))?.id ?? null, pollMilliseconds };
  }
  #flush() {
    const retained = new Map(this.#runs);
    const counts = new Map<string, number>();
    for (const run of Array.from(this.#runs.values()).reverse()) {
      const board = run.board;
      const count = 1 + (counts.get(board) ?? 0);
      counts.set(board, count);
      if (count > this.limit && terminal(run.status)) retained.delete(run.id);
    }
    if (this.path !== null) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const next = this.path + ".new";
      writeFileSync(next, JSON.stringify(Array.from(retained.values(), (run) => run.snapshot())), { mode: 0o600 });
      renameSync(next, this.path);
    }
    this.#runs = retained;
  }
}
