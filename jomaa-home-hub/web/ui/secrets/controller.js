import { workflowRun, outcome } from "../../../dist/secrets/workflow.js";
import { SecretFile } from "./file.js";

const secrets = "/api/secrets";
const redeploy = secrets + "/redeploy";

export class SecretController {
  #files = new Map();
  #view;
  #listing;
  #write;
  #poll;
  #confirming;
  #deploy;
  #timer;
  #running = false;
  constructor(session, view) {
    this.#view = view;
    this.#listing = session.operation();
    this.#write = session.operation();
    this.#poll = session.operation();
  }
  close() {
    clearTimeout(this.#timer);
    this.#running = false;
    this.#confirming = this.#deploy = undefined;
    for (const file of this.#files.values()) file.close();
    this.#files.clear();
    this.#view.clear();
  }
  refresh() {
    this.#view.display(this.#files.values(), this.#deploy, this.#running);
  }
  load() {
    return this.#listing.run(
      (send) => send(secrets),
      ({ files, redeploy }) => {
        const previous = this.#files;
        this.#files = new Map(
          files.map((summary) => {
            const file = previous.get(summary.file);
            file?.refresh(summary);
            return [summary.file, file ?? new SecretFile(summary)];
          }),
        );
        for (const [name, file] of previous) if (!this.#files.has(name)) file.close();
        this.#deploy = redeploy;
        this.refresh();
      },
    );
  }
  async #confirm(title, allowed, send, accept, fail) {
    if (this.#confirming || !allowed()) return;
    const prompt = this.#view.confirm(title);
    this.#confirming = prompt;
    try {
      const password = await prompt;
      if (this.#confirming !== prompt || password === null || !allowed()) return;
      return await this.#write.run((request) => send(request, password), accept, fail);
    } finally {
      if (this.#confirming === prompt) this.#confirming = undefined;
    }
  }
  reveal(file, key) {
    const allowed = () => this.#files.get(file.name) === file && file.canReveal(key);
    return this.#confirm(
      "Reveal " + key,
      allowed,
      (send, password) => send(secrets + "/reveal", { method: "POST", body: { file: file.name, key, password } }),
      ({ value }) => {
        if (!allowed()) return;
        file.show(key, value);
        this.#view.message("");
        this.refresh();
      },
    );
  }
  save(file) {
    const changes = file.changes;
    if (!changes.length) return;
    return this.#confirm(
      `Save ${changes.length} change${changes.length === 1 ? "" : "s"} to ${file.name}`,
      () => this.#files.get(file.name) === file && file.exists && file.matches(changes),
      (send, password) => send(secrets, { method: "PUT", body: { file: file.name, password, changes } }),
      () => {
        if (this.#files.get(file.name) !== file) return;
        file.acknowledge(changes);
        this.#view.saved(file);
        return this.load();
      },
    );
  }
  deploy() {
    return this.#confirm(
      "Redeploy now",
      () => !this.#running && this.#deploy?.available,
      (send, password) => {
        this.#view.starting();
        return send(redeploy, { method: "POST", body: { password } });
      },
      (value) => this.#follow(workflowRun(value)),
      (error) => {
        this.#view.message(error.message);
        this.refresh();
      },
    );
  }
  #follow(run) {
    this.#running = true;
    this.#view.started(run);
    this.refresh();
    const finish = () => {
      this.#running = false;
      this.refresh();
    };
    const wait = (message) => {
      this.#view.progress(message);
      this.#timer = setTimeout(poll, this.#deploy.pollSeconds * 1000);
    };
    const poll = () =>
      this.#poll.run(
        (send) => send(redeploy + "/" + encodeURIComponent(run.id)),
        (value) => {
          try {
            const result = workflowRun(value);
            const progress = outcome(run, result);
            if (!progress.finished)
              return wait(
                progress.waiting ? "Waiting for GitHub to start the run…" : `The deploy is ${result.status}…`,
              );
            this.#view.completed(progress.succeeded, result.conclusion);
          } catch (error) {
            this.#view.progress(error.message);
          }
          finish();
        },
        (error) => {
          if (error.retryable !== false)
            return wait("Waiting for the hub to come back; it restarts during the deploy…");
          this.#view.progress(error.message);
          finish();
        },
      );
    void poll();
  }
}
