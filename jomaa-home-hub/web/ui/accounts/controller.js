import { AccountDirectory } from "./directory.js";
import { directoryApi } from "./gateway.js";
export class AccountsController {
  #directory;
  #selected;
  #created;
  #view;
  #inventory;
  #details;
  #session;
  #grant;
  constructor(session, view) {
    this.#session = session;
    this.#view = view;
    this.#inventory = session.operation();
    this.#details = session.operation();
    this.#grant = session.operation();
  }
  get current() {
    return this.#selected;
  }
  close() {
    this.#created = null;
    this.#directory = null;
    this.#selected = null;
    this.#view.clear();
  }
  load() {
    this.#details.cancel();
    return this.#inventory.run(directoryApi.read, async (snapshot) => {
      this.#directory = new AccountDirectory(snapshot);
      this.#selected = this.#directory?.fromLocation(location.hash);
      this.#view.rows(this.#directory.entries, this.current);
      await this.#inspect();
    });
  }
  navigate() {
    this.#selected = this.#directory?.fromLocation(location.hash);
    return this.#inspect();
  }
  select(entry) {
    if (!this.#directory?.entries.includes(entry)) return;
    this.#selected = entry;
    history.replaceState(null, "", "#" + entry.hash);
    return this.#inspect(true);
  }
  dismiss() {
    const row = this.current;
    history.replaceState(null, "", location.pathname + location.search);
    this.#selected = null;
    this.#inspect();
    this.#view.focusRow(row);
  }
  #inspect(focus = false) {
    this.#details.cancel();
    this.#grant.cancel();
    const entry = this.current;
    this.#view.select(entry);
    if (entry === null || !this.#directory) return;
    if (!entry) {
      this.#view.detailError("This link or account was not found.");
      return;
    }
    const focusHeading = () => {
      if (focus) this.#view.focusHeading();
    };
    if (entry.invite) {
      this.#view.loading();
      return this.#details.run(
        directoryApi.inspect(entry),
        (result) => {
          entry.applyDetails(result);
          this.#view.rows(this.#directory.entries, entry);
          this.#view.details(entry, this.#directory, this.#created);
          focusHeading();
        },
        (error) => {
          this.#view.detailError(error.message);
          focusHeading();
        },
      );
    }
    this.#view.details(entry, this.#directory);
    focusHeading();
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
  async revoke(entry) {
    if (!this.#directory?.entries.includes(entry) || !entry.canChangeInvitation) return;
    return this.#session.operation().run(directoryApi.revoke(entry), () => {
      if (this.#created?.id === entry.invite.id) this.#created = null;
      this.#view.saved("Invite revoked.");
      return this.load();
    });
  }
  async remove(entry) {
    if (!this.#directory?.entries.includes(entry) || !entry.account) return;
    return this.#session.operation().run(
      directoryApi.remove(entry),
      () => {
        if (!entry.invite && this.current === entry) this.dismiss();
        this.#view.saved(`Deleted ${entry.account.username}.`);
        return this.load();
      },
      (error) => this.#writeFailed(entry, error),
    );
  }
  expire(expiresAt) {
    const entry = this.current;
    if (!entry?.canChangeInvitation) return;
    return this.#details.run(
      directoryApi.expire(entry, expiresAt),
      () => {
        this.#view.saved("Link expiration saved.");
        return this.load();
      },
      (error) => this.#view.detailError(error.message),
    );
  }
  updateAccount(entry, grants) {
    if (!entry.account) return;
    return this.#write(entry, directoryApi.grantAccount(entry, grants), ({ account }) => {
      entry.updateAccount(account);
      this.#view.saved(`Saved ${account.username}.`);
    });
  }
  updateInvite(entry, grants) {
    if (!entry.canChangeInvitation) return;
    return this.#write(entry, directoryApi.grantInvite(entry, grants), ({ invite }) => {
      entry.invite = invite;
      this.#view.saved("Link access saved.");
    });
  }
  #write(entry, request, apply) {
    if (entry !== this.current) return;
    return this.#grant.run(
      request,
      (result) => {
        apply(result);
        return true;
      },
      (error) => this.#writeFailed(entry, error),
    );
  }
  async #writeFailed(entry, error) {
    this.#view.failed(error.message);
    if ([404, 409, 412].includes(error.status)) await this.load();
    if (this.current === entry) this.#view.detailError(error.message);
    return false;
  }
}
