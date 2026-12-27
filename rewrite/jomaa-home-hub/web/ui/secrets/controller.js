import { SecretFile } from "./file.js";
const secrets = "/api/secrets";
const redeploy = secrets + "/redeploy";
const runDone = "completed";
const deployed = "success";

export class SecretController {
  #files = new Map();
  #view;
  #load;
  #action;
  #poll;
  #timer;
  #run;
  #redeploy;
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
  async reveal(file, key) {
    const password = await this.#view.confirm("Reveal " + key);
    if (password === null || file !== this.#files.get(file.name)) return;
    await this.#action.run(
      (send) => send(secrets + "/reveal", { method: "POST", body: { file: file.name, key, password } }),
      ({ value }) => {
        if (file !== this.#files.get(file.name)) return;
        file.show(key, value);
        this.#view.message("");
        this.refresh();
      },
    );
  }
  async save(file) {
    const changes = file.changes;
    if (!changes.length) return;
    const password = await this.#view.confirm(
      `Save ${changes.length} change${changes.length === 1 ? "" : "s"} to ${file.name}`,
    );
    if (password === null || file !== this.#files.get(file.name)) return;
    await this.#action.run(
      (send) => send(secrets, { method: "PUT", body: { file: file.name, password, changes } }),
      async () => {
        file.discard();
        this.#view.saved(file);
        await this.load();
      },
    );
  }
  async deploy() {
    if (this.#run || !this.#redeploy?.available) return;
    const password = await this.#view.confirm("Redeploy now");
    if (password === null || this.#run || !this.#redeploy?.available) return;
    this.#view.starting();
    await this.#action.run(
      (send) => send(redeploy, { method: "POST", body: { password } }),
      (run) => {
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
  }
  #next(run) {
    if (this.#run !== run) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#follow(run), this.#redeploy.pollSeconds * 1000);
  }
  #follow(run) {
    if (this.#run !== run) return;
    return this.#poll.run(
      (send) => send(redeploy + "/" + encodeURIComponent(run.id)),
      (result) => {
        if (result.attempt >= run.attempt && result.status === runDone) {
          this.#run = undefined;
          this.#view.completed(result.conclusion === deployed, result.conclusion);
          this.refresh();
          return;
        }
        this.#view.progress(
          result.attempt < run.attempt ? "Waiting for GitHub to start the run…" : `The deploy is ${result.status}…`,
        );
        this.#next(run);
      },
      () => {
        this.#view.progress("Waiting for the hub to come back; it restarts during the deploy…");
        this.#next(run);
      },
    );
  }
}
