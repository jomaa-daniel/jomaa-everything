import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { parseJson } from "../json.js";
import { storedRun } from "./events.js";
import {
  PicoError,
  terminal,
  type ImageRun,
  type FlashRequest,
  type PicoTarget,
  type PicoInventoryTarget,
} from "./types.js";

export function failRun(run: ImageRun, message: string) {
  run.status = "failed";
  run.message = message;
  run.updatedAt = Date.now();
  for (const check of run.checks) {
    if (terminal(check.status)) continue;
    check.status = "failed";
    check.message = message;
  }
}

/** Owns persisted runs. Request credentials never enter a run. */
export class ImageHistory {
  readonly #runs = new Map<string, ImageRun>();
  constructor(
    private readonly path: string | null,
    private readonly limit: number,
  ) {
    if (path === null) return;
    try {
      const entries = parseJson(readFileSync(path, "utf8"));
      if (!Array.isArray(entries)) throw new Error("Invalid stored imaging runs");
      for (const entry of entries) {
        const run = storedRun(entry);
        if (!terminal(run.status)) failRun(run, "The hub restarted before verification completed");
        this.#runs.set(run.id, run);
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    this.flush();
  }

  begin(targetId: string, request: FlashRequest) {
    const createdAt = Date.now();
    const features = [...request.features];
    const checks = features.map((feature): ImageRun["checks"][number] => ({
      feature,
      evidence: null,
      status: "pending",
      message: "Awaiting image startup",
    }));
    const run: ImageRun = {
      id: randomUUID(),
      createdAt,
      updatedAt: createdAt,
      features,
      checks,
      targetId,
      runtimeTargetId: null,
      wifiTransport: request.wifi?.transport ?? null,
      status: "queued",
      stage: "queued",
      message: "Imaging requested",
    };
    this.#runs.set(run.id, run);
    try {
      this.flush();
    } catch (error) {
      this.#runs.delete(run.id);
      throw error;
    }
    return run;
  }
  get(id: string) {
    const run = this.#runs.get(id);
    if (!run) throw new PicoError(404, "Imaging run not found");
    return structuredClone(run);
  }
  inventory(targets: PicoTarget[], pollMilliseconds: number) {
    const runs = Array.from(this.#runs.values()).reverse();
    const items: PicoInventoryTarget[] = targets.map((target) => ({
      ...target,
      history: runs
        .filter((run) => run.targetId === target.id || run.runtimeTargetId === target.id)
        .slice(0, this.limit)
        .map(({ id, createdAt, status, features }) => ({ id, createdAt, status, features: [...features] })),
    }));
    return { targets: items, activeRunId: runs.find((r) => !terminal(r.status))?.id ?? null, pollMilliseconds };
  }
  flush() {
    const counts = new Map<string, number>();
    for (const run of Array.from(this.#runs.values()).reverse()) {
      const board = run.runtimeTargetId ?? run.targetId;
      const count = 1 + (counts.get(board) ?? 0);
      counts.set(board, count);
      if (count > this.limit && terminal(run.status)) this.#runs.delete(run.id);
    }
    if (this.path === null) return;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const next = this.path + ".new";
    writeFileSync(next, JSON.stringify([...this.#runs.values()]), { mode: 0o600 });
    renameSync(next, this.path);
  }
}
