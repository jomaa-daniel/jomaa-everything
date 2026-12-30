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
  #installation;
  #activeRun;
  #stored;
  #storage;
  #changed = false;
  #save = new WiringSave();
  simulating = false;
  inspecting = false;
  inspectionError = "";
  saving = false;

  constructor(target, { catalog, activeRun, storage, installation, shared }) {
    this.shared = shared;
    this.#storage = storage;
    this.#installation = installation;
    this.update(target, catalog, activeRun);
    const saved = storage?.readDraft(target.key);
    if (saved && WiringDraft.restorable(saved.wiring, catalog)) {
      this.#stored = saved;
      this.#changed = !!(saved.installId && this.configuration && saved.installId !== this.configuration.installId);
    }
    this.draft = new WiringDraft(this.#stored?.wiring ?? this.baseline);
  }

  static example(catalog, { wiring }, shared) {
    if (!WiringDraft.restorable(wiring, catalog)) throw new Error("Invalid simulator wiring");
    const installation = {
      features: allFeatures,
      wiring,
      wifi: { transport: shared?.transport ?? catalog.defaultWifiTransport },
    };
    return new BoardSelection({ key: simulatorKey }, { catalog, installation, shared });
  }
  get key() {
    return this.target.key;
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
  get wifi() {
    return this.target.wifi;
  }
  get configuration() {
    return this.wifi?.configuration;
  }
  get wifiReady() {
    return !!(this.wifi?.available && this.configuration);
  }
  get usbReady() {
    return !!(this.target.usb?.available && this.target.usb.mode === BootMode.runtime && !this.#activeRun);
  }
  get usbBusy() {
    return !!(!this.wifiReady && this.target.usb?.available && this.#activeRun);
  }
  get disconnected() {
    return !this.standalone && !reachable(this.target);
  }
  get live() {
    return this.wifiReady && !this.virtual && this.hasBoardWiring;
  }
  get fan() {
    if (this.virtual) return null;
    return this.reportedBoard.supports(wiringParts.fan) || typeof this.wifi?.fanInverted === "boolean"
      ? this.wifi
      : null;
  }

  get #ready() {
    return (
      !this.inspectionError &&
      this.hasBoardWiring &&
      (this.wifiReady || (this.usbReady && !!this.#installation?.wiring))
    );
  }
  get pending() {
    return this.inspecting || this.saving;
  }
  get editable() {
    return !this.shared && !this.pending && (this.virtual || this.disconnected || this.#ready);
  }
  get canCapture() {
    return this.live && this.editable && !pending(this.configuration);
  }
  get canSave() {
    return !this.virtual && this.editable && this.#ready && this.dirty && !this.saveProblem;
  }
  get saveProblem() {
    return this.draft.problem(this.board);
  }
  get saveStatus() {
    return this.#save.message;
  }
  get baseline() {
    return this.desired ?? this.catalog.defaults;
  }
  get wiring() {
    return this.draft.value;
  }
  get draftSaved() {
    return !!this.#stored && this.draft.matches(this.#stored.wiring);
  }
  get dirty() {
    return !this.standalone && !this.virtualDrawing && !this.draft.matches(this.baseline);
  }
  get unsavedChanges() {
    return this.dirty && !this.draftSaved;
  }
  get imageChanged() {
    return this.#changed && this.dirty;
  }

  #syncDraft() {
    if (this.virtual || this.pending || (!this.#stored && !this.disconnected)) return;
    const dirty = this.dirty;
    if (dirty ? this.draftSaved : !this.#stored) return;
    const snapshot = dirty ? { wiring: structuredClone(this.wiring), installId: this.configuration?.installId } : null;
    if (this.#storage.writeDraft(this.key, snapshot)) this.#stored = snapshot;
  }
  edited() {
    if (this.dirty) this.#save.edited();
    else this.#changed = false;
    this.#syncDraft();
  }
  discard() {
    this.draft = new WiringDraft(this.baseline);
    this.#changed = false;
    this.#syncDraft();
  }

  #resolve() {
    const image = this.wifiReady || !this.#installation ? this.configuration : this.#installation;
    this.desired = image?.wiring;
    this.applied = image === this.configuration ? image?.reportedWiring : this.desired;
    const features = image?.features ?? [];
    const transport = image?.transport ?? image?.wifi?.transport ?? null;
    this.reportedBoard = new PicoBoard(this.catalog, transport, features);
    this.hasBoardWiring = !!this.applied && this.reportedBoard.hasWiring;
    this.needsFeature = !!this.applied && !this.reportedBoard.hasWiring;
    this.board = this.reportedBoard;
    if (!this.hasBoardWiring && (this.disconnected || this.simulating))
      this.board = new PicoBoard(this.catalog, transport, allFeatures);
    else if (this.simulating) {
      const extra = virtualParts.filter((part) => this.virtualPart(part)).map((part) => part.feature);
      this.board = new PicoBoard(this.catalog, transport, features.concat(extra));
    }
  }
  update(target, catalog, activeRun) {
    if (this.target && this.dirty && this.configuration?.installId !== target.wifi?.configuration?.installId)
      this.#changed = true;
    if (target.usb?.available && target.usb.id !== this.target?.usb?.id) this.#installation = null;
    this.target = target;
    this.catalog = catalog;
    this.#activeRun = activeRun;
    this.#resolve();
  }
  #accept(configuration) {
    this.target = { ...this.target, wifi: { ...this.wifi, configuration } };
    this.#resolve();
  }
  async inspect(gateway, fetchWifi, signal) {
    this.inspectionError = "";
    const readWifi = fetchWifi && this.wifi?.available;
    this.inspecting = !!(readWifi || (!this.wifiReady && this.usbReady));
    if (readWifi) {
      const configuration = await gateway.wifi(this.wifi.id, signal);
      if (signal.aborted) return;
      this.#accept(configuration);
    }
    if (this.wifiReady || !this.usbReady) return;
    const installed = await gateway.usb.inspect(this.target.usb.id, signal);
    if (signal.aborted) return;
    this.#installation = installed;
    this.#resolve();
  }
  settled() {
    this.saving = this.inspecting = false;
    this.#syncDraft();
  }
  observed(preserve) {
    if (!preserve) this.discard();
    const confirmed = this.wifiReady && this.#save.observe(this.configuration);
    this.edited();
    return confirmed && this.applied?.strip.enabled ? this.applied.strip : null;
  }
  async save(gateway, signal) {
    if (!this.canSave) return;
    this.saving = true;
    if (this.wifiReady) {
      const configuration = await gateway.queue(this.wifi, this.wiring, signal);
      if (signal.aborted) return;
      this.#accept(configuration);
      this.#save.observe(configuration);
    } else {
      const installed = await gateway.configure(this.target.usb.id, this.wiring, signal);
      if (signal.aborted) return;
      this.#installation = installed;
      this.#resolve();
      this.discard();
      this.#save.confirmUsb();
    }
    this.#changed = false;
  }
  startSimulation() {
    this.simulating = true;
    this.#resolve();
  }
  restoreSimulation(wiring) {
    if (this.virtualDrawing)
      this.draft = new WiringDraft(WiringDraft.restorable(wiring, this.catalog) ? wiring : this.catalog.defaults);
  }
  stopSimulation() {
    if (this.virtualDrawing) this.discard();
    else if (this.hasBoardWiring) {
      if (this.virtualPart(wiringParts.strip)) this.wiring.strip = structuredClone(this.desired.strip);
      if (this.virtualPart(wiringParts.button)) delete this.wiring.button;
      const { encoder } = this.wiring;
      if (encoder.target && !this.reportedBoard.validButtonTarget(this.wiring, encoder.target)) delete encoder.target;
    }
    this.simulating = false;
    this.#resolve();
    this.#syncDraft();
  }
}
