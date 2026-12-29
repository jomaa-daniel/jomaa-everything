import { BootMode } from "../imaging/selection.js";
import { PicoBoard, wiringGroups, wiringParts } from "/debug/pico-pins.js";
import { WiringDraft } from "/debug/wiring-draft.js";
import { pending, WiringSave } from "/debug/wiring-save.js";
import { simulatorKey } from "./storage.js";

const virtualParts = [wiringParts.strip, wiringParts.button];
export const virtualGroups = wiringGroups.filter((group) => virtualParts.includes(wiringParts[group]));
const allFeatures = Object.values(wiringParts).map((part) => part.feature);
export const reachable = (board) => Boolean(board?.wifi?.available || board?.usb?.available);

export class BoardSelection {
  #installed;
  #running;
  #imageChanged = false;
  #save = new WiringSave();
  simulating = false;
  #stored;
  #storage;
  inspecting = false;
  inspectionError = "";
  saving = false;
  constructor(target, catalog, activeRun, shared = null) {
    this.shared = shared;
    this.update(target, catalog, activeRun);
    this.discard();
  }
  restoreDraft(storage) {
    this.#storage = storage;
    const saved = storage.readDraft(this.key);
    if (!WiringDraft.restorable(saved?.wiring, this.catalog)) return;
    this.#stored = saved;
    this.draft = new WiringDraft(saved.wiring);
    this.#imageChanged = Boolean(
      saved.installId && this.configuration && saved.installId !== this.configuration.installId,
    );
  }
  syncDraft() {
    if (!this.#storage || this.virtual || this.inspecting || this.saving) return;
    if (!this.#stored && !this.disconnected) return;
    if (!this.dirty) {
      if (this.#stored && this.#storage.writeDraft(this.key, null)) this.#stored = null;
    } else if (!this.draftSaved) {
      const snapshot = { wiring: structuredClone(this.wiring), installId: this.configuration?.installId };
      if (this.#storage.writeDraft(this.key, snapshot)) this.#stored = snapshot;
    }
  }
  get draftSaved() {
    return !!this.#stored && this.draft.matches(this.#stored.wiring);
  }
  get unsavedChanges() {
    return this.dirty && !this.draftSaved;
  }
  static example(catalog, drawing, shared) {
    const selection = new BoardSelection({ key: simulatorKey }, catalog, null, shared);
    if (!WiringDraft.restorable(drawing.wiring, catalog)) throw new Error("Invalid simulator wiring");
    selection.acceptUsb({
      features: allFeatures,
      wiring: drawing.wiring,
      wifi: { transport: shared?.transport ?? catalog.defaultWifiTransport },
    });
    selection.discard();
    return selection;
  }
  get key() {
    return this.target.key;
  }
  get wiring() {
    return this.draft.value;
  }
  get standalone() {
    return this.key === simulatorKey;
  }
  get virtual() {
    return this.standalone || this.simulating;
  }
  get virtualDrawing() {
    return this.simulating && !this.hasBoardWiring && !this.#stored;
  }
  virtualPart(part) {
    return this.simulating && !this.reportedBoard.supports(part);
  }
  get dirty() {
    return Boolean(
      !this.standalone && !this.virtualDrawing && !this.draft.matches(this.desired ?? this.catalog.defaults),
    );
  }
  get #ready() {
    return (
      !this.inspectionError && this.hasBoardWiring && (this.wifiReady || (this.usbReady && !!this.#installed?.wiring))
    );
  }
  get editable() {
    return !this.shared && !this.inspecting && !this.saving && (this.virtual || this.disconnected || this.#ready);
  }
  get live() {
    return this.wifiReady && !this.virtual && this.hasBoardWiring;
  }
  get canCapture() {
    return this.live && this.editable && !pending(this.configuration);
  }
  get fan() {
    return !this.virtual &&
      (this.reportedBoard.supports(wiringParts.fan) || typeof this.wifi?.fanInverted === "boolean")
      ? this.wifi
      : null;
  }
  get imageChanged() {
    return this.#imageChanged && this.dirty;
  }
  get saveStatus() {
    return this.#save.message;
  }
  get saveProblem() {
    return this.draft.problem(this.board);
  }
  get canSave() {
    return !this.virtual && this.editable && this.#ready && this.dirty && !this.saveProblem;
  }

  #resolveBoard() {
    const usb = this.#installed;
    this.wifi = this.target.wifi;
    this.configuration = this.wifi?.configuration;
    this.wifiReady = Boolean(this.wifi?.available && this.configuration);
    this.usbBusy = !this.wifiReady && this.#running;
    const wifi = this.wifiReady || !usb ? this.configuration : null;
    const features = wifi?.features ?? usb?.features;
    const transport = wifi?.transport ?? usb?.wifi?.transport ?? null;
    this.desired = wifi?.wiring ?? usb?.wiring;
    this.applied = wifi?.reportedWiring ?? usb?.wiring;
    const actual = new PicoBoard(this.catalog, transport, features ?? []);
    this.reportedBoard = actual;
    this.hasBoardWiring = !!this.applied && actual.hasWiring;
    this.needsFeature = !!(features && this.applied && !actual.hasWiring);
    if (!this.hasBoardWiring && (this.disconnected || this.simulating)) {
      this.board = new PicoBoard(this.catalog, actual.transport, allFeatures);
    } else if (this.simulating) {
      const extra = virtualParts.filter((part) => !actual.supports(part)).map((part) => part.feature);
      this.board = new PicoBoard(this.catalog, actual.transport, [...features, ...extra]);
    } else this.board = actual;
  }
  update(target, catalog, activeRun) {
    if (this.target && this.dirty && this.configuration?.installId !== target.wifi?.configuration?.installId)
      this.#imageChanged = true;
    if (target.usb?.available && this.target?.usb?.id !== target.usb.id) this.#installed = null;
    this.catalog = catalog;
    this.target = target;
    this.disconnected = !this.standalone && !reachable(target);
    this.usbReady = Boolean(target.usb?.available && target.usb.mode === BootMode.runtime && !activeRun);
    this.#running = !!(target.usb?.available && activeRun);
    this.#resolveBoard();
  }
  acceptWifi(configuration) {
    this.target = { ...this.target, wifi: { ...this.wifi, configuration } };
    this.#resolveBoard();
  }
  acceptUsb(installation) {
    this.#installed = installation;
    this.#resolveBoard();
  }
  inspected(preserve) {
    if (!preserve) this.discard();
    const confirmed = this.wifiReady && this.#save.observe(this.configuration);
    if (this.dirty) this.#save.edited();
    return confirmed;
  }
  discard() {
    this.draft = new WiringDraft(this.desired ?? this.catalog.defaults);
    this.#imageChanged = false;
    this.syncDraft();
  }
  restoreSimulation(wiring) {
    if (this.virtualDrawing)
      this.draft = new WiringDraft(WiringDraft.restorable(wiring, this.catalog) ? wiring : this.catalog.defaults);
  }
  edited() {
    if (this.dirty) this.#save.edited();
    else this.#imageChanged = false;
    this.syncDraft();
  }
  async save(gateway, signal) {
    if (!this.canSave) return;
    this.saving = true;
    try {
      if (this.wifiReady) {
        const reply = await gateway.queue(this.wifi, this.wiring, signal);
        if (signal.aborted) return;
        this.acceptWifi(reply);
        this.#save.observe(reply);
      } else {
        const installation = await gateway.configure(this.target.usb.id, this.wiring, signal);
        if (signal.aborted) return;
        this.acceptUsb(installation);
        this.discard();
        this.#save.confirmUsb();
      }
      this.#imageChanged = false;
    } finally {
      this.saving = false;
      this.syncDraft();
    }
  }
  startSimulation() {
    this.simulating = true;
    this.#resolveBoard();
  }
  stopSimulation() {
    if (this.virtualDrawing) this.discard();
    else if (this.hasBoardWiring) {
      const next = structuredClone(this.wiring);
      if (this.virtualPart(wiringParts.strip)) next.strip = this.desired.strip;
      if (this.virtualPart(wiringParts.button)) delete next.button;
      if (next.encoder.target && !this.reportedBoard.validButtonTarget(next, next.encoder.target))
        delete next.encoder.target;
      this.draft = new WiringDraft(next);
    }
    this.simulating = false;
    this.#resolveBoard();
    this.syncDraft();
  }
}
