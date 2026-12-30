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
  /** Read newest first. The file records runs in creation order. */
  #runs: ImageVerification[] = [];
  constructor(
    private readonly path: string | null,
    private readonly limit: number,
  ) {
    if (path === null) return;
    try {
      const entries = parseJson(readFileSync(path, "utf8"));
      if (!Array.isArray(entries)) throw new Error("Invalid stored imaging runs");
      this.#runs = entries.map((entry) => ImageVerification.restore(entry)).reverse();
      if (new Set(this.#runs.map((run) => run.id)).size !== entries.length) throw new Error("Duplicate imaging run");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    this.#flush();
  }

  begin(targetId: string, request: FlashRequest, imager: PicoImager) {
    const run = ImageVerification.begin(targetId, request);
    this.#flush([run, ...this.#runs]);
    const snapshot = run.snapshot();
    const completion = run.flash(imager, request, () => {
      this.#flush();
    });
    return { snapshot, completion };
  }
  get(id: string) {
    const run = this.#runs.find((run) => run.id === id);
    if (!run) throw new PicoError(404, "Imaging run not found");
    return run.snapshot();
  }
  inventory(targets: PicoTarget[], pollMilliseconds: number) {
    const runs = this.#runs.map((run) => run.snapshot());
    const items: PicoInventoryTarget[] = targets.map((target) => ({
      ...target,
      history: runs
        .filter((run) => run.targetId === target.id || run.runtimeTargetId === target.id)
        .slice(0, this.limit)
        .map(({ id, createdAt, status, features }) => ({ id, createdAt, status, features: [...features] })),
    }));
    return { targets: items, activeRunId: runs.find((r) => !terminal(r.status))?.id ?? null, pollMilliseconds };
  }
  #flush(runs = this.#runs) {
    const counts = new Map<string, number>();
    const retained = runs.filter((run) => {
      const count = (counts.get(run.board) ?? 0) + 1;
      counts.set(run.board, count);
      return count <= this.limit || !terminal(run.status);
    });
    if (this.path !== null) {
      const next = this.path + ".new";
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      writeFileSync(next, JSON.stringify(retained.map((run) => run.snapshot()).reverse()), { mode: 0o600 });
      renameSync(next, this.path);
    }
    this.#runs = retained;
  }
}
