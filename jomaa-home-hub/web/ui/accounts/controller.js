import { AccountDirectory } from "./directory.js";
import { directoryApi } from "./gateway.js";

export class AccountsController {
  #directory;
  #selected;
  #created;
  #view;
  #inventory;
  #detail;
  #grants;
  #session;
  constructor(session, view) {
    this.#session = session;
    this.#view = view;
    this.#inventory = session.operation();
    this.#detail = session.operation();
    this.#grants = session.operation();
  }
  get current() {
    return this.#selected;
  }
  close() {
    this.#inventory.cancel();
    this.#detail.cancel();
    this.#created = this.#directory = this.#selected = null;
    this.#view.clear();
  }
  load() {
    this.#detail.cancel();
    return this.#inventory.run(directoryApi.read, (snapshot) => {
      this.#directory = new AccountDirectory(snapshot);
      const entry = this.#directory.fromLocation(location.hash);
      this.#view.rows(this.#directory.entries, entry);
      return this.#open(entry);
    });
  }
  navigate() {
    if (this.#directory) return this.#open(this.#directory.fromLocation(location.hash));
  }
  select(entry) {
    if (!this.#directory?.entries.includes(entry)) return;
    history.replaceState(null, "", "#" + entry.hash);
    return this.#open(entry, true);
  }
  dismiss() {
    const previous = this.current;
    history.replaceState(null, "", location.pathname + location.search);
    this.#open(null);
    this.#view.focusRow(previous);
  }
  #open(entry, focus = false) {
    this.#detail.cancel();
    this.#grants.cancel();
    this.#selected = entry;
    const view = this.#view;
    view.select(entry);
    if (entry === null) return;
    if (!entry) return view.detailError("This link or account was not found.");
    const show = () => {
      view.details(entry, this.#directory, this.#created);
      if (focus) view.focusHeading();
    };
    if (!entry.invite) return show();
    view.loading();
    return this.#detail.run(
      directoryApi.inspect(entry),
      (result) => {
        entry.applyDetails(result);
        view.rows(this.#directory.entries, entry);
        show();
      },
      (error) => {
        view.detailError(error.message);
        if (focus) view.focusHeading();
      },
    );
  }
  create() {
    return this.#session.operation().run(directoryApi.create, async ({ invite, token }) => {
      this.#created = { id: invite.id, url: location.origin + "/join#" + token };
      history.replaceState(null, "", "#" + new URLSearchParams({ invite: invite.id }));
      this.#view.created(invite);
      await this.load();
      if (this.current?.invite?.id === invite.id) this.#view.focusHeading();
    });
  }
  revoke(entry) {
    if (!this.#directory?.entries.includes(entry) || !entry.canChangeInvitation) return;
    return this.#session.operation().run(directoryApi.revoke(entry), () => {
      if (this.#created?.id === entry.invite.id) this.#created = null;
      return this.#saved("Invite revoked.");
    });
  }
  remove(entry) {
    if (!this.#directory?.entries.includes(entry) || !entry.account) return;
    return this.#session.operation().run(
      directoryApi.remove(entry),
      () => {
        if (!entry.invite && this.current === entry) this.dismiss();
        return this.#saved(`Deleted ${entry.account.username}.`);
      },
      (error) => this.#failed(entry, error),
    );
  }
  #saved(message) {
    this.#view.saved(message);
    return this.load();
  }
  expire(expiresAt) {
    const entry = this.current;
    if (!entry?.canChangeInvitation) return;
    return this.#detail.run(
      directoryApi.expire(entry, expiresAt),
      () => this.#saved("Link expiration saved."),
      (error) => this.#view.detailError(error.message),
    );
  }
  updateAccount(entry, grants) {
    if (entry !== this.current || !entry.account) return;
    return this.#grants.run(
      directoryApi.grantAccount(entry, grants),
      ({ account }) => {
        entry.updateAccount(account);
        this.#view.saved(`Saved ${account.username}.`);
        return true;
      },
      (error) => this.#failed(entry, error),
    );
  }
  updateInvite(entry, grants) {
    if (entry !== this.current || !entry.canChangeInvitation) return;
    return this.#grants.run(
      directoryApi.grantInvite(entry, grants),
      ({ invite }) => {
        entry.invite = invite;
        this.#view.saved("Link access saved.");
        return true;
      },
      (error) => this.#failed(entry, error),
    );
  }
  async #failed(entry, error) {
    this.#view.failed(error.message);
    if ([404, 409, 412].includes(error.status)) await this.load();
    if (this.current === entry) this.#view.detailError(error.message);
    return false;
  }
}
