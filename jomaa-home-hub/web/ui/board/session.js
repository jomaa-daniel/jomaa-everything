import { RequestScope } from "/home/request-scope.js";
import { BoardSelection } from "./board.js";
import { BoardStorage, simulatorKey } from "./storage.js";
import { denied } from "./dom.js";
import { example } from "./examples.js";
import { sharedDrawing, sharedLinks } from "/debug/sharing.js";

function physicalBoards(usbTargets, wifiDevices) {
  const boards = new Map();
  const board = (device, key) => {
    if (!boards.has(key)) boards.set(key, { key, name: device.name, usb: null, wifi: null });
    return boards.get(key);
  };
  for (const usb of usbTargets) board(usb, usb.uniqueId ?? "usb:" + usb.id).usb = usb;
  const connected = new Set(["online", "degraded"]);
  for (const wifi of wifiDevices) {
    const entry = board(wifi, wifi.uniqueId ?? "wifi:" + wifi.id);
    entry.name = wifi.name;
    entry.wifi = { ...wifi, available: connected.has(wifi.status) };
  }
  return Array.from(boards.values());
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export class BoardSession {
  #scope = new RequestScope();
  #inventory = this.#scope.operation();
  #inspection = this.#scope.operation();
  #save = this.#scope.operation();
  #timer;
  #open = false;
  #visible = true;
  #warning = "";
  boards = [];
  selection = null;
  catalog = null;
  shared = null;
  owner = false;
  activeRun = null;

  constructor(gateway, view) {
    this.gateway = gateway;
    this.view = view;
  }

  async open(access, failed, request) {
    if (!access.edit && !access.shared)
      throw new Error("Ask the owner for Device health or Shared Pico boards access.");
    this.failed = failed;
    this.#open = true;
    this.owner = access.owner;
    this.storage = new BoardStorage(access.username, access.node, this.view.notice);
    this.view.enter(access);
    if (access.requested !== null || !access.edit) {
      if (!access.shared) throw new Error("You do not have access to this shared board.");
      const first = this.owner ? null : await sharedLinks(this.gateway.client, access.requested, request.signal);
      if (!request.isCurrent()) return;
      const id = access.requested ?? first;
      if (!id) {
        this.view.notice("No boards have been shared with this account.");
        return;
      }
      const { snapshot, catalog } = await sharedDrawing(this.gateway.client, id, request.signal);
      if (!request.isCurrent()) return;
      if (!snapshot.drawing?.wiring) throw new Error("Ask the owner to share a new copy of this board.");
      this.shared = { id, ...snapshot };
      this.catalog = catalog;
      this.view.enterShared();
      this.openExample();
      return;
    }
    if (!this.owner && access.shared) await sharedLinks(this.gateway.client, null, request.signal);
    if (request.isCurrent()) await this.refresh();
  }

  close() {
    this.#open = false;
    this.#scope.reset();
    clearTimeout(this.#timer);
    this.view.reset();
    this.catalog = this.activeRun = this.selection = this.shared = null;
    this.owner = false;
    this.boards = [];
    this.#warning = "";
  }
  forget() {
    this.storage?.select(null);
  }
  get pending() {
    return !!(this.selection?.saving || this.selection?.inspecting);
  }
  setVisible(visible) {
    this.#visible = visible;
    if (!visible) clearTimeout(this.#timer);
    else if (this.#open && this.catalog && !this.shared) void this.refresh(true);
  }
  #schedule() {
    clearTimeout(this.#timer);
    if (this.#visible && this.#open && this.catalog && !this.shared)
      this.#timer = setTimeout(() => void this.refresh(true), this.catalog.pollMilliseconds);
  }
  async refresh(automatic = false) {
    if (!this.#open || this.shared || this.selection?.saving) return;
    if (this.selection?.inspecting) {
      this.#schedule();
      return;
    }
    clearTimeout(this.#timer);
    const op = this.#inventory.begin();
    if (!automatic) this.view.refreshing(true);
    try {
      const inventory = await this.gateway.discover(op.signal);
      if (!op.isCurrent()) return;
      this.catalog = inventory.catalog;
      this.activeRun = inventory.activeRunId;
      this.boards = physicalBoards(inventory.targets, inventory.catalog.devices);
      if (!this.selection?.virtual && !this.pending) await this.#reconcile(automatic);
      if (!op.isCurrent()) return;
      this.view.inventory();
      if (!automatic || inventory.warning !== this.#warning) this.view.notice(inventory.warning, !!inventory.warning);
      this.#warning = inventory.warning;
    } catch (error) {
      if (op.isCurrent()) {
        this.#warning = error.message;
        this.failed(error);
      }
    } finally {
      if (op.isCurrent()) {
        this.view.refreshing(false);
        this.#schedule();
      }
      op.finish();
    }
  }
  async #reconcile(automatic) {
    const current = this.selection;
    const key = current?.key ?? this.storage.selected();
    if (!key) return;
    if (key === simulatorKey) return this.openExample();
    const target = this.boards.find((board) => board.key === key);
    if (!current) {
      if (target) await this.#select(target, false);
      else if (/^[a-f0-9]{16}$/.test(key))
        await this.#select({ key, name: `Pico ${key}`, usb: null, wifi: null }, false);
      return;
    }
    const preserve = current.dirty;
    const previous = current.target;
    const wasUsb = current.usbReady;
    const wasWifi = current.wifiReady;
    current.update(
      target ?? { ...previous, usb: null, wifi: previous.wifi && { ...previous.wifi, available: false } },
      this.catalog,
      this.activeRun,
    );
    if (
      !automatic ||
      (!current.wifiReady && current.usbReady && (!wasUsb || wasWifi || previous.usb?.id !== current.target.usb?.id))
    )
      return this.inspect(preserve, false);
    if (equal(previous, current.target) && wasUsb === current.usbReady) return;
    if (current.wifiReady) current.inspectionError = "";
    this.#observe(current, preserve);
    current.syncDraft();
    this.view.render();
  }

  async choose(target) {
    if (this.selection?.saving || this.selection?.key === target.key || this.shared) return;
    this.storage.select(target.key);
    await this.#select(this.boards.find((item) => item.key === target.key) ?? target, true);
  }
  async #select(target, fetchWifi) {
    this.view.leaveSelection();
    this.selection = new BoardSelection(target, this.catalog, this.activeRun);
    this.selection.restoreDraft(this.storage);
    this.view.selected();
    await this.inspect(this.selection.draftSaved, fetchWifi);
  }
  #observe(selection, preserve) {
    if (selection.inspected(preserve) && selection.applied?.strip.enabled)
      this.view.confirmStrip(selection.applied.strip);
  }
  async inspect(preserve = this.selection.dirty, fetchWifi = true) {
    const board = this.selection;
    if (board.virtual || board.saving) return;
    clearTimeout(this.#timer);
    const request = this.#inspection.begin();
    const wifi = fetchWifi && board.wifi?.available;
    board.inspecting = Boolean(wifi || (!board.wifiReady && board.usbReady));
    board.inspectionError = "";
    this.view.render();
    try {
      if (wifi) {
        const configuration = await this.gateway.wifi(board.wifi.id, request.signal);
        if (!request.isCurrent()) return;
        board.acceptWifi(configuration);
      }
      if (!board.wifiReady && board.usbReady) {
        const installed = await this.gateway.inspect(board.target.usb.id, request.signal);
        if (!request.isCurrent()) return;
        board.acceptUsb(installed);
      }
      this.#observe(board, preserve);
    } catch (error) {
      if (request.isCurrent()) {
        board.inspectionError = error.message;
        if (denied(error)) this.failed(error);
      }
    } finally {
      if (request.isCurrent()) {
        board.inspecting = false;
        board.syncDraft();
        this.view.render();
        this.#schedule();
      }
      request.finish();
    }
  }

  async save() {
    const board = this.selection;
    if (!board?.canSave) return;
    const request = this.#save.begin();
    this.#inventory.cancel();
    clearTimeout(this.#timer);
    this.view.beginSave();
    try {
      const saving = board.save(this.gateway, request.signal);
      this.view.inventory();
      this.view.render();
      await saving;
    } catch (error) {
      if (!request.isCurrent()) return;
      this.view.saveFailed(error);
      if (denied(error)) this.failed(error);
    } finally {
      if (request.isCurrent()) {
        this.view.inventory();
        this.view.render();
        this.#schedule();
      }
      request.finish();
    }
  }
  openExample(reset = false, display = false) {
    if (!this.catalog || this.pending) return;
    const stored = this.shared?.drawing ?? (!reset && this.storage.load(this.storage.drawingKey(simulatorKey, false)));
    const drawing = stored?.wiring ? stored : example(this.catalog, display);
    this.view.leaveSelection();
    this.#scope.reset();
    this.selection = BoardSelection.example(this.catalog, drawing, this.shared);
    if (!this.shared) this.storage.select(simulatorKey);
    this.view.selected();
    this.view.example(drawing, display);
    this.#schedule();
  }
}
