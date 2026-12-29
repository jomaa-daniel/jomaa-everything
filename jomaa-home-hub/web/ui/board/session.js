import { BootMode } from "../imaging/selection.js";
import { online } from "../../../dist/health/reporter-state.js";
import { RequestScope } from "/home/request-scope.js";
import { BoardSelection } from "./board.js";
import { WiringDraft } from "/debug/wiring-draft.js";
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
  for (const usb of usbTargets) {
    if (!Object.values(BootMode).includes(usb.mode)) throw new Error("Invalid USB mode");
    board(usb, usb.uniqueId ?? "usb:" + usb.id).usb = usb;
  }
  for (const wifi of wifiDevices) {
    const entry = board(wifi, wifi.uniqueId ?? "wifi:" + wifi.id);
    entry.name = wifi.name;
    entry.wifi = { ...wifi, available: online(wifi) };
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
    const first =
      access.shared && !this.owner ? await sharedLinks(this.gateway.client, access.requested, request.signal) : null;
    if (!request.isCurrent()) return;
    if (access.requested === null && access.edit) return this.refresh();
    if (!access.shared) throw new Error("You do not have access to this shared board.");
    const id = access.requested ?? first;
    if (!id) return this.view.notice("No boards have been shared with this account.");
    const { snapshot, catalog } = await sharedDrawing(this.gateway.client, id, request.signal);
    if (!request.isCurrent()) return;
    if (!snapshot.drawing?.wiring) throw new Error("Ask the owner to share a new copy of this board.");
    this.shared = { id, ...snapshot };
    this.catalog = catalog;
    this.view.enterShared();
    this.openExample();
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
    if (this.selection?.inspecting) return this.#schedule();
    clearTimeout(this.#timer);
    if (!automatic) this.view.refreshing(true);
    return this.#inventory.run(
      (signal) => this.gateway.discover(signal),
      async ({ catalog, activeRunId, targets, warning }, op) => {
        this.boards = physicalBoards(targets, catalog.devices);
        this.catalog = catalog;
        this.activeRun = activeRunId;
        if (!this.selection?.virtual && !this.pending) await this.#reconcile(automatic);
        if (!op.isCurrent()) return;
        this.view.inventory();
        if (!automatic || warning !== this.#warning) this.view.notice(warning, !!warning);
        this.#warning = warning;
      },
      (error) => {
        this.#warning = error.message;
        this.failed(error);
      },
      () => {
        this.view.refreshing(false);
        this.#schedule();
      },
    );
  }
  async #reconcile(automatic) {
    const current = this.selection;
    const key = current?.key ?? this.storage.selected();
    if (!key) return;
    if (key === simulatorKey) return this.openExample();
    const target = this.boards.find((board) => board.key === key);
    if (!current) {
      if (target) return this.#select(target, false);
      if (/^[a-f0-9]{16}$/.test(key)) return this.#select({ key, name: `Pico ${key}`, usb: null, wifi: null }, false);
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

  canLeave() {
    return !this.selection?.unsavedChanges || confirm("Discard unsaved connection changes?");
  }
  choose(key) {
    const target = this.boards.find((board) => board.key === key);
    if (!target || this.selection?.saving || this.selection?.key === key || this.shared) return;
    this.storage.select(key);
    return this.#select(target, true);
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
    const wifi = fetchWifi && board.wifi?.available;
    board.inspecting = Boolean(wifi || (!board.wifiReady && board.usbReady));
    board.inspectionError = "";
    this.view.render();
    return this.#inspection.run(
      async (signal) => {
        if (wifi) {
          const configuration = await this.gateway.wifi(board.wifi.id, signal);
          if (signal.aborted) return;
          board.acceptWifi(configuration);
        }
        if (!board.wifiReady && board.usbReady) return this.gateway.inspect(board.target.usb.id, signal);
      },
      (installation) => {
        if (installation) board.acceptUsb(installation);
        this.#observe(board, preserve);
      },
      (error) => {
        board.inspectionError = error.message;
        if (denied(error)) this.failed(error);
      },
      () => {
        board.inspecting = false;
        board.syncDraft();
        this.view.render();
        this.#schedule();
      },
    );
  }

  save() {
    const board = this.selection;
    if (!board?.canSave) return;
    this.#inventory.cancel();
    clearTimeout(this.#timer);
    this.view.beginSave();
    const render = () => {
      this.view.inventory();
      this.view.render();
    };
    return this.#save.run(
      (signal) => {
        const saving = board.save(this.gateway, signal);
        render();
        return saving;
      },
      undefined,
      (error) => {
        this.view.saveFailed(error);
        if (denied(error)) this.failed(error);
      },
      () => {
        render();
        this.#schedule();
      },
    );
  }
  openExample(reset = false, display = false) {
    if (!this.catalog || this.pending) return;
    const stored = this.shared?.drawing ?? (!reset && this.storage.load(this.storage.drawingKey(simulatorKey, false)));
    let drawing = stored;
    if (!this.shared && stored && !WiringDraft.restorable(stored.wiring, this.catalog)) {
      if (!confirm("The simulator wiring is invalid. Replace this drawing with the example?")) return;
      drawing = null;
    }
    drawing ||= example(this.catalog, display);
    const selection = BoardSelection.example(this.catalog, drawing, this.shared);
    this.view.leaveSelection();
    this.#scope.reset();
    this.selection = selection;
    if (!this.shared) this.storage.select(simulatorKey);
    this.view.selected();
    this.view.example(drawing, display);
    this.#schedule();
  }
}
