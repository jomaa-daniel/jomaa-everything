import { workflowRun, outcome } from "../../../dist/secrets/workflow.js";
import { SecretFile } from "./file.js";
const secrets = "/api/secrets";
const redeploy = secrets + "/redeploy";

export class SecretController {
  #files = new Map();
  #view;
  #load;
  #action;
  #poll;
  #timer;
  #run;
  #redeploy;
  #pending;
  constructor(session, view) {
    this.#view = view;
    this.#load = session.operation();
    this.#action = session.operation();
    this.#poll = session.operation();
  }
  close() {
    clearTimeout(this.#timer);
    this.#run = undefined;
    this.#redeploy = undefined;
    this.#pending = undefined;
    for (const file of this.#files.values()) file.close();
    this.#files.clear();
    this.#view.clear();
  }
  refresh() {
    this.#view.display(this.#files.values(), this.#redeploy, Boolean(this.#run));
  }
  load() {
    return this.#load.run(
      (send) => send(secrets),
      (listing) => {
        this.#redeploy = listing.redeploy;
        const files = new Map();
        for (const summary of listing.files) {
          const file = this.#files.get(summary.file) ?? new SecretFile(summary);
          file.refresh(summary);
          files.set(file.name, file);
        }
        for (const file of this.#files.values()) if (!files.has(file.name)) file.close();
        this.#files = files;
        this.refresh();
      },
    );
  }
  async #confirm(title, submit) {
    if (this.#pending) return;
    const pending = (this.#pending = Symbol());
    try {
      const password = await this.#view.confirm(title);
      if (password !== null && this.#pending === pending) await submit(password);
    } finally {
      if (this.#pending === pending) this.#pending = undefined;
    }
  }
  async reveal(file, key) {
    if (!file.canReveal(key)) return;
    return this.#confirm("Reveal " + key, (password) => {
      if (file !== this.#files.get(file.name) || !file.canReveal(key)) return;
      return this.#action.run(
        (send) => send(secrets + "/reveal", { method: "POST", body: { file: file.name, key, password } }),
        ({ value }) => {
          if (file !== this.#files.get(file.name) || !file.canReveal(key)) return;
          file.show(key, value);
          this.#view.message("");
          this.refresh();
        },
      );
    });
  }
  async save(file) {
    const changes = file.changes;
    if (!changes.length) return;
    return this.#confirm(
      `Save ${changes.length} change${changes.length === 1 ? "" : "s"} to ${file.name}`,
      (password) => {
        if (file !== this.#files.get(file.name) || !file.matches(changes)) return;
        return this.#action.run(
          (send) => send(secrets, { method: "PUT", body: { file: file.name, password, changes } }),
          async () => {
            if (file !== this.#files.get(file.name)) return;
            file.acknowledge(changes);
            this.#view.saved(file);
            await this.load();
          },
        );
      },
    );
  }
  async deploy() {
    if (this.#run || !this.#redeploy?.available) return;
    return this.#confirm("Redeploy now", (password) => {
      if (this.#run || !this.#redeploy?.available) return;
      this.#view.starting();
      return this.#action.run(
        (send) => send(redeploy, { method: "POST", body: { password } }),
        (value) => {
          const run = workflowRun(value);
          this.#run = run;
          this.#view.started(run);
          this.refresh();
          void this.#follow(run);
        },
        (error) => {
          this.#view.message(error.message);
          this.refresh();
        },
      );
    });
  }
  #next(run) {
    if (this.#run !== run) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#follow(run), this.#redeploy.pollSeconds * 1000);
  }
  #stopFollowing(error) {
    this.#run = undefined;
    this.#view.progress(error.message);
    this.refresh();
  }
  #follow(run) {
    if (this.#run !== run) return;
    return this.#poll.run(
      (send) => send(redeploy + "/" + encodeURIComponent(run.id)),
      (value) => {
        let result, progress;
        try {
          result = workflowRun(value);
          progress = outcome(run, result);
        } catch (error) {
          return this.#stopFollowing(error);
        }
        if (progress.finished) {
          this.#run = undefined;
          this.#view.completed(progress.succeeded, result.conclusion);
          this.refresh();
          return;
        }
        this.#view.progress(
          progress.waiting ? "Waiting for GitHub to start the run…" : `The deploy is ${result.status}…`,
        );
        this.#next(run);
      },
      (error) => {
        if (error.retryable === false) return this.#stopFollowing(error);
        this.#view.progress("Waiting for the hub to come back; it restarts during the deploy…");
        this.#next(run);
      },
    );
  }
}
