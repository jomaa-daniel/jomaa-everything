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
    const scan = handler.handleDiscovery({});
    const advertisements = await call(abortable(scan, signal));
    return advertisements.map(
      ({
        instanceName,
        deviceName,
        vendorId,
        productId,
        deviceType,
        longDiscriminator,
        commissioningMode,
        addresses,
        port,
      }) => ({
        instanceName,
        deviceName,
        vendorId,
        productId,
        deviceType,
        longDiscriminator,
        commissioningMode,
        addresses: addresses ?? [],
        port,
      }),
    );
  }

  async commission(code: string, networkOnly: boolean, signal: AbortSignal) {
    const request = code.startsWith("MT:") ? { qrCode: code } : { manualCode: code };
    return abortable(this.#commission(request, networkOnly, signal), signal);
  }

  /** Hold the advertisement while rechecking its pairing window. */
  async register(code: string, instanceName: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return abortable(this.#register(code, instanceName, signal), signal);
  }

  async #register(code: string, instanceName: string, signal: AbortSignal) {
    const busy = this.#registering;
    if (busy.has(instanceName)) throw new MatterError("This device is already being paired.");
    busy.add(instanceName);
    try {
      const scan = await this.discover(signal);
      const selected = scan.find((item) => item.instanceName === instanceName && item.commissioningMode !== 0);
      if (!selected)
        throw new MatterError("This device is no longer accepting pairing. Enable pairing and scan again.");
      return await this.#commission(selectedCommissioningRequest(code, selected), true, signal);
    } finally {
      busy.delete(instanceName);
    }
  }

  async #commission(
    request: CommissioningRequest,
    networkOnly: boolean,
    signal: AbortSignal,
  ): Promise<CommissionedNode> {
    signal.throwIfAborted();
    const running = this.requireRunning();
    const operation = this.#allocate(running, request, networkOnly, signal);
    const paired = await call(operation);
    signal.throwIfAborted();
    const { available, is_bridge } = running.handler.getNodeDetails(paired);
    return { node_id: Number(paired), available, is_bridge };
  }

  async #allocate(running: Running, request: CommissioningRequest, networkOnly: boolean, signal: AbortSignal) {
    const { config, controller, handler } = running;
    const credentials = networkOnly || !handler.bleEnabled ? {} : radioCredentials(config);
    await controller.certificateService();
    let left = maxNodeIdAttempts;
    for (;;) {
      signal.throwIfAborted();
      const next = await config.allocateNodeId((id) => handler.isNodeIdInUse(NodeId(id)));
      signal.throwIfAborted();
      const nodeId = NodeId(next);
      try {
        const response = await handler.commissionNode({
          ...request,
          ...credentials,
          nodeId,
          onNetworkOnly: networkOnly,
        });
        return response.nodeId;
      } catch (err) {
        if (--left === 0 || !isIdentityConflict(err)) throw err;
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
    if (!/^[0-9a-fA-F]+$/.test(dataset) || dataset.length % 2 !== 0) {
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
  const network =
    wifi?.ssid && wifi.credentials
      ? { wifiCredentials: { wifiSsid: wifi.ssid, wifiCredentials: wifi.credentials } }
      : {};
  if (!thread?.dataset) return network;
  return { ...network, threadCredentials: { networkName: "", operationalDataset: thread.dataset } };
}

function setupPayload(code: string, discriminator: number) {
  try {
    if (!code.startsWith("MT:")) {
      const manual = ManualPairingCodeCodec.decode(code);
      return { payload: manual, matches: manual.shortDiscriminator === discriminator >> 8 };
    }
    const [qr, ...others] = QrPairingCodeCodec.decode(code);
    if (!qr || others.length) throw new Error("Single QR code required");
    return { payload: qr, matches: qr.discriminator === discriminator };
  } catch {
    throw new MatterError("Invalid Matter setup code. Check the digits or paste the complete MT: QR payload.");
  }
}

function compatible(encoded: number | undefined, advertised: number) {
  return encoded === undefined || advertised < 0 || advertised === encoded;
}

export function selectedCommissioningRequest(code: string, device: CommissionableDevice): SelectedCommissioningRequest {
  const { longDiscriminator, vendorId, productId, addresses, port } = device;
  const { matches, payload } = setupPayload(code, longDiscriminator);
  if (!matches || !compatible(payload.vendorId, vendorId) || !compatible(payload.productId, productId))
    throw new MatterError("This setup code does not match the selected device.");
  const selected: SelectedCommissioningRequest = { passcode: payload.passcode, longDiscriminator };
  const [ip] = addresses;
  return ip === undefined ? selected : { ...selected, knownAddress: { ip, port } };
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
