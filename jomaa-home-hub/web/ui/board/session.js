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
  for (const usb of usbTargets) {
    const key = usb.uniqueId ?? "usb:" + usb.id;
    boards.set(key, { key, name: usb.name, usb, wifi: null });
  }
  for (const device of wifiDevices) {
    const key = device.uniqueId ?? "wifi:" + device.id;
    const usb = boards.get(key)?.usb ?? null;
    boards.set(key, { key, name: device.name, usb, wifi: { ...device, available: online(device) } });
  }
  return [...boards.values()];
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export class BoardSession {
  #scope = new RequestScope();
  #inventory = this.#scope.operation();
  #boardRequest = this.#scope.operation();
  #timer;
  #visible = true;
  #warning = "";
  boards = [];
  selection = null;
  catalog = null;
  shared = null;
  owner = false;
  activeRun = null;

  constructor(gateway, createView) {
    this.gateway = gateway;
    this.view = createView(this);
  }

  async open(access, failed, request) {
    const { edit, requested, owner, username, node } = access;
    if (!edit && !access.shared) throw new Error("Ask the owner for Device health or Shared Pico boards access.");
    this.failed = failed;
    this.owner = owner;
    this.storage = new BoardStorage(username, node, this.view.notice);
    this.view.enter(access);
    const { client } = this.gateway;
    const { signal } = request;
    let id = requested;
    if (access.shared && !owner) {
      const first = await sharedLinks(client, requested, signal);
      if (!request.isCurrent()) return;
      id ??= first;
    }
    if (edit && requested === null) return this.refresh();
    if (!access.shared) throw new Error("You do not have access to this shared board.");
    if (!id) return this.view.notice("No boards have been shared with this account.");
    const copy = await sharedDrawing(client, id, signal);
    if (!request.isCurrent()) return;
    if (!copy.snapshot.drawing?.wiring) throw new Error("Ask the owner to share a new copy of this board.");
    this.catalog = copy.catalog;
    this.shared = { id, ...copy.snapshot };
    this.openExample();
  }
  close() {
    this.storage = null;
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
    return !!this.selection?.pending;
  }
  get canShare() {
    return this.owner && !this.shared && !!(this.selection?.hasBoardWiring || this.selection?.virtual);
  }
  get #polling() {
    return !!(this.storage && this.catalog && this.#visible && !this.shared);
  }
  setVisible(visible) {
    this.#visible = visible;
    clearTimeout(this.#timer);
    if (this.#polling) void this.refresh(true);
  }
  #schedule() {
    clearTimeout(this.#timer);
    if (this.#polling && !this.pending)
      this.#timer = setTimeout(() => this.refresh(true), this.catalog.pollMilliseconds);
  }
  refresh(automatic = false) {
    if (!this.storage || this.shared || this.pending) return;
    clearTimeout(this.#timer);
    if (!automatic) this.view.refreshing(true);
    return this.#inventory.run(
      (signal) => this.gateway.discover(signal),
      ({ catalog, activeRunId, targets, warning }) => {
        this.boards = physicalBoards(targets, catalog.devices);
        this.catalog = catalog;
        this.activeRun = activeRunId;
        if (!automatic || warning !== this.#warning) this.view.notice(warning, !!warning);
        this.#warning = warning;
        this.view.inventory();
        if (!this.selection?.virtual && !this.pending) return this.#reconcile(automatic);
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
  #reconcile(automatic) {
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
    const { target: previous, dirty, usbReady, wifiReady } = current;
    const offline = { ...previous, usb: null, wifi: previous.wifi && { ...previous.wifi, available: false } };
    current.update(target ?? offline, this.catalog, this.activeRun);
    const usbChanged = !usbReady || wifiReady || previous.usb?.id !== current.target.usb?.id;
    if (!automatic || (current.usbReady && !current.wifiReady && usbChanged)) return this.inspect(dirty, false);
    if (equal(previous, current.target) && usbReady === current.usbReady) return;
    if (current.wifiReady) current.inspectionError = "";
    this.#accept(dirty);
    this.view.render();
  }
  #accept(preserve) {
    const strip = this.selection.observed(preserve);
    if (strip) this.view.confirmStrip(strip);
  }

  canLeave(message = "Discard unsaved connection changes?") {
    return !this.selection?.unsavedChanges || confirm(message);
  }
  choose(key) {
    if (this.shared || this.selection?.saving || this.selection?.key === key) return;
    const target = this.boards.find((board) => board.key === key);
    if (!target || !this.canLeave()) return;
    this.#inventory.cancel();
    return this.#select(target, true);
  }
  #replace(board) {
    this.#boardRequest.cancel();
    this.view.leaveSelection();
    this.selection = board;
    if (!this.shared) this.storage.select(board.key);
    this.view.selected();
  }
  #select(target, fetchWifi) {
    const board = new BoardSelection(target, this);
    this.#replace(board);
    return this.inspect(board.draftSaved, fetchWifi);
  }
  #operate(send, accept, fail) {
    clearTimeout(this.#timer);
    const board = this.selection;
    const render = () => {
      this.view.inventory();
      this.view.render();
    };
    const request = this.#boardRequest.run(
      send,
      accept,
      (error) => {
        fail(error);
        if (denied(error)) this.failed(error);
      },
      () => {
        board.settled();
        render();
        this.#schedule();
      },
    );
    render();
    return request;
  }
  inspect(preserve = this.selection?.dirty, fetchWifi = true) {
    const board = this.selection;
    if (!board || board.virtual || board.pending) return;
    return this.#operate(
      (signal) => board.inspect(this.gateway, fetchWifi, signal),
      () => this.#accept(preserve),
      (error) => {
        board.inspectionError = error.message;
      },
    );
  }
  save() {
    const board = this.selection;
    if (!board?.canSave) return;
    this.#inventory.cancel();
    this.view.refreshing(false);
    this.view.beginSave();
    return this.#operate(
      (signal) => board.save(this.gateway, signal),
      undefined,
      (error) => this.view.saveFailed(error),
    );
  }
  openExample(reset = false, display = false) {
    if (!this.catalog || this.pending) return;
    let drawing = this.shared?.drawing;
    if (!this.shared && !reset) {
      drawing = this.storage.load(this.storage.drawingKey(simulatorKey, false));
      if (drawing && !WiringDraft.restorable(drawing.wiring, this.catalog)) {
        if (!confirm("The simulator wiring is invalid. Replace this drawing with the example?")) return;
        drawing = null;
      }
    }
    drawing ||= example(this.catalog, display);
    const board = BoardSelection.example(this.catalog, drawing, this.shared);
    this.#inventory.cancel();
    this.#replace(board);
    this.view.example(drawing, display);
    this.#schedule();
  }
}
