import { ConfigStorage, type MatterController } from "@matter-server/ws-controller";
import { IdentityConflictError, MatterError as MatterJsError, NodeId } from "@matter/main";
import { ManualPairingCodeCodec, QrPairingCodeCodec } from "@matter/main/types";
import type { Log } from "../log.js";
import { domain } from "../domain-settings.js";
import { call } from "./protocol.js";
import { abortable, MatterError, type CommissionableDevice, type CommissionedNode } from "./nodes.js";
import type { Running } from "./fabric.js";
const credentialId = ConfigStorage.DEFAULT_CREDENTIAL_ID;
const maxNodeIdAttempts = domain.matter.maxNodeIdAttempts;

type CommissioningRequest = Parameters<MatterController["commandHandler"]["commissionNode"]>[0];
type SelectedCommissioningRequest = Extract<CommissioningRequest, { passcode: number; longDiscriminator: number }>;

export class Pairing {
  readonly #registering = new Set<string>();
  constructor(
    private readonly requireRunning: () => Running,
    private readonly log: Log,
  ) {}
  /** Discovers commissioning advertisements over mDNS without Bluetooth. */
  async discover(signal: AbortSignal): Promise<CommissionableDevice[]> {
    signal.throwIfAborted();
    const { handler } = this.requireRunning();
    const found = await call(abortable(handler.handleDiscovery({}), signal));
    return found.map((ad) => ({
      instanceName: ad.instanceName,
      deviceName: ad.deviceName,
      vendorId: ad.vendorId,
      productId: ad.productId,
      deviceType: ad.deviceType,
      longDiscriminator: ad.longDiscriminator,
      commissioningMode: ad.commissioningMode,
      addresses: ad.addresses ?? [],
      port: ad.port,
    }));
  }
  async commission(code: string, networkOnly: boolean, signal: AbortSignal) {
    const request = code.startsWith("MT:") ? { qrCode: code } : { manualCode: code };
    return abortable(this.#commission(request, networkOnly, signal), signal);
  }

  /** Hold the advertisement while rechecking its pairing window. */
  async register(code: string, instanceName: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.#registering.has(instanceName)) throw new MatterError("This device is already being paired.");
    this.#registering.add(instanceName);
    return abortable(this.#pairSelected(instanceName, code, signal), signal);
  }
  async #pairSelected(name: string, code: string, signal: AbortSignal) {
    try {
      const devices = await this.discover(signal);
      const selected = devices.find((ad) => ad.commissioningMode !== 0 && ad.instanceName === name);
      if (!selected)
        throw new MatterError("This device is no longer accepting pairing. Enable pairing and scan again.");
      return await this.#commission(selectedCommissioningRequest(code, selected), true, signal);
    } finally {
      this.#registering.delete(name);
    }
  }
  async #commission(
    request: CommissioningRequest,
    networkOnly: boolean,
    signal: AbortSignal,
  ): Promise<CommissionedNode> {
    signal.throwIfAborted();
    const running = this.requireRunning();
    const paired = await call(this.#allocate(running, request, networkOnly, signal));
    signal.throwIfAborted();
    const details = running.handler.getNodeDetails(paired);
    return { node_id: Number(paired), available: details.available, is_bridge: details.is_bridge };
  }
  async #allocate(
    { handler, controller, config }: Running,
    request: CommissioningRequest,
    onNetworkOnly: boolean,
    signal: AbortSignal,
  ) {
    const radio = handler.bleEnabled && !onNetworkOnly ? radioCredentials(config) : {};
    const options = { ...request, ...radio, onNetworkOnly };
    await controller.certificateService();
    let remaining = maxNodeIdAttempts;
    for (;;) {
      signal.throwIfAborted();
      const nodeId = NodeId(await config.allocateNodeId((id) => handler.isNodeIdInUse(NodeId(id))));
      signal.throwIfAborted();
      try {
        const paired = await handler.commissionNode({ ...options, nodeId });
        return paired.nodeId;
      } catch (error) {
        remaining--;
        if (remaining <= 0 || !isIdentityConflict(error)) throw error;
        this.log.warn("matter node id already in use, retrying with the next", { nodeId: String(nodeId) });
      }
    }
  }
  /** Sets the Wi-Fi network handed to devices during pairing. */
  async setWiFiCredentials(ssid: string, password: string): Promise<void> {
    const { config } = this.requireRunning();
    await call(config.setWifiCredentials(credentialId, ssid, password));
  }

  /** Sets the Thread network handed to devices during pairing. */
  async setThreadDataset(dataset: string): Promise<void> {
    const { config } = this.requireRunning();
    if (!/^(?:[a-fA-F0-9]{2})+$/.test(dataset)) {
      throw new MatterError(
        "Invalid Thread operational dataset: must be a non-empty hex string with even length (each byte is two hex characters)",
      );
    }
    await call(config.setThreadCredentials(credentialId, dataset));
  }
}
function radioCredentials(storage: ConfigStorage) {
  const wifi = storage.getWifiCredentials(credentialId);
  const thread = storage.getThreadCredentials(credentialId);
  return {
    ...(wifi?.ssid && wifi.credentials
      ? { wifiCredentials: { wifiSsid: wifi.ssid, wifiCredentials: wifi.credentials } }
      : {}),
    ...(thread?.dataset ? { threadCredentials: { networkName: "", operationalDataset: thread.dataset } } : {}),
  };
}

function setupPayload(code: string, discriminator: number) {
  try {
    if (code.startsWith("MT:")) {
      const decoded = QrPairingCodeCodec.decode(code);
      const payload = decoded[0];
      if (decoded.length !== 1 || !payload) throw new Error("Single QR code required");
      return { payload, matches: payload.discriminator === discriminator };
    }
    const payload = ManualPairingCodeCodec.decode(code);
    return { payload, matches: payload.shortDiscriminator === discriminator >> 8 };
  } catch {
    throw new MatterError("Invalid Matter setup code. Check the digits or paste the complete MT: QR payload.");
  }
}

function compatible(encoded: number | undefined, advertised: number) {
  return encoded === undefined || advertised < 0 || advertised === encoded;
}

export function selectedCommissioningRequest(code: string, device: CommissionableDevice): SelectedCommissioningRequest {
  const { payload, matches } = setupPayload(code, device.longDiscriminator);
  const vendor = compatible(payload.vendorId, device.vendorId);
  const product = compatible(payload.productId, device.productId);
  if (!(matches && vendor && product)) throw new MatterError("This setup code does not match the selected device.");
  const ip = device.addresses[0];
  return {
    passcode: payload.passcode,
    longDiscriminator: device.longDiscriminator,
    ...(ip === undefined ? {} : { knownAddress: { ip, port: device.port } }),
  };
}

/** Whether an error (or any error in its cause chain) is a matter.js node id collision. */
function isIdentityConflict(error: unknown): boolean {
  const seen = new Set<Error>();
  let reason = error;
  while (reason instanceof Error && !seen.has(reason)) {
    if (reason instanceof MatterJsError && reason.id === IdentityConflictError.id) return true;
    seen.add(reason);
    reason = reason.cause;
  }
  return false;
}
