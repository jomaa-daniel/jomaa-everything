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
  #board;
  #preview;
  #imageChanged = false;
  #save = new WiringSave();
  #simulating = false;
  #catalog;
  #target;
  #activeRun;
  #draft;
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
    this.#stored = storage.readDraft(this.key, this.catalog.defaults);
    if (!this.#stored) return;
    this.#draft = new WiringDraft(this.#stored.wiring);
    this.#imageChanged = Boolean(
      this.#stored.installId && this.configuration && this.#stored.installId !== this.configuration.installId,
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
    selection.acceptUsb({
      features: allFeatures,
      wiring: { ...catalog.defaults, ...drawing.wiring },
      wifi: { transport: shared?.transport ?? catalog.defaultWifiTransport },
    });
    selection.discard();
    return selection;
  }
  get catalog() {
    return this.#catalog;
  }
  get target() {
    return this.#target;
  }
  get key() {
    return this.target.key;
  }
  get draft() {
    return this.#draft;
  }
  get wiring() {
    return this.#draft.value;
  }
  get wifi() {
    return this.target.wifi;
  }
  get configuration() {
    return this.wifi?.configuration;
  }
  get wifiReady() {
    return Boolean(this.wifi?.available && this.configuration);
  }
  get usbBusy() {
    return !this.wifiReady && this.target.usb?.available && this.#activeRun;
  }
  get usbReady() {
    return Boolean(this.target.usb?.available && this.target.usb.mode === "runtime" && !this.#activeRun);
  }
  get #network() {
    return this.wifiReady || !this.#installed ? this.configuration : null;
  }
  get #features() {
    return this.#network?.features ?? this.#installed?.features;
  }
  get applied() {
    return this.#network?.reportedWiring ?? this.#installed?.wiring;
  }
  get desired() {
    return this.#network?.wiring ?? this.#installed?.wiring;
  }
  get needsFeature() {
    return !!(this.#features && this.applied && !this.#board.hasWiring);
  }
  get hasBoardWiring() {
    return !!(this.applied && this.#board.hasWiring);
  }
  get board() {
    return this.#preview ?? this.#board;
  }
  get reportedBoard() {
    return this.#board;
  }
  get standalone() {
    return this.key === simulatorKey;
  }
  get simulating() {
    return this.#simulating;
  }
  get virtual() {
    return this.standalone || this.simulating;
  }
  get virtualDrawing() {
    return this.simulating && !this.hasBoardWiring && !this.#stored;
  }
  virtualPart(part) {
    return this.simulating && !this.#board.supports(part);
  }
  get disconnected() {
    return !this.standalone && !reachable(this.target);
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
    return !this.virtual && (this.#board.supports(wiringParts.fan) || typeof this.wifi?.fanInverted === "boolean")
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
    const transport = this.#network?.transport ?? this.#installed?.wifi?.transport ?? null;
    this.#board = new PicoBoard(this.catalog, transport, this.#features ?? []);
    if (!this.hasBoardWiring && (this.disconnected || this.simulating)) {
      this.#preview = new PicoBoard(this.catalog, this.#board.transport, allFeatures);
    } else if (this.simulating) {
      const features = new Set([...this.#features, ...virtualParts.map((part) => part.feature)]);
      this.#preview = new PicoBoard(this.catalog, this.#board.transport, [...features]);
    } else this.#preview = null;
  }

  update(target, catalog, activeRun) {
    if (this.#target && this.dirty && this.configuration?.installId !== target.wifi?.configuration?.installId)
      this.#imageChanged = true;
    if (this.#target?.usb?.id !== target.usb?.id && target.usb?.available) this.#installed = null;
    this.#target = target;
    this.#catalog = catalog;
    this.#activeRun = activeRun;
    this.#resolveBoard();
  }
  acceptWifi(configuration) {
    this.#target = { ...this.target, wifi: { ...this.wifi, configuration } };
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
    this.#draft = new WiringDraft(this.desired ?? this.catalog.defaults);
    this.#imageChanged = false;
    this.syncDraft();
  }
  restoreSimulation(wiring) {
    if (this.virtualDrawing) this.#draft = new WiringDraft(wiring ?? this.catalog.defaults);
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
        const reply = await gateway.queue(this.wifi.id, this.wiring, signal);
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
    this.#simulating = true;
    this.#resolveBoard();
  }
  stopSimulation() {
    if (this.virtualDrawing) this.discard();
    else if (this.hasBoardWiring) {
      const next = structuredClone(this.wiring);
      if (this.virtualPart(wiringParts.strip)) next.strip = this.desired.strip;
      if (this.virtualPart(wiringParts.button)) delete next.button;
      if (next.encoder.target && !this.#board.validButtonTarget(next, next.encoder.target)) delete next.encoder.target;
      this.#draft = new WiringDraft(next);
    }
    this.#simulating = false;
    this.#resolveBoard();
    this.syncDraft();
  }
}
