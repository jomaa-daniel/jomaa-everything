import { ConfigStorage, type MatterController } from "@matter-server/ws-controller";
import { MatterError as MatterJsError, NodeId } from "@matter/main";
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
    const devices = await call(abortable(handler.handleDiscovery({}), signal));
    return devices.map((device) => ({
      instanceName: device.instanceName,
      deviceName: device.deviceName,
      vendorId: device.vendorId,
      productId: device.productId,
      deviceType: device.deviceType,
      longDiscriminator: device.longDiscriminator,
      commissioningMode: device.commissioningMode,
      addresses: device.addresses ?? [],
      port: device.port,
    }));
  }

  /**
   * Pairs a new device using its QR code ("MT:...") or manual pairing code.
   * Set networkOnly for devices already on the network, so the controller
   * doesn't try Bluetooth. Wi-Fi and Thread devices need credentials set first.
   */
  async commission(code: string, networkOnly: boolean, signal: AbortSignal): Promise<CommissionedNode> {
    return this.#commission(code.startsWith("MT:") ? { qrCode: code } : { manualCode: code }, networkOnly, signal);
  }

  /** Pairs the selected network advertisement with the supplied setup code. */
  async register(code: string, instanceName: string, signal: AbortSignal): Promise<CommissionedNode> {
    if (this.#registering.has(instanceName)) throw new MatterError("This device is already being paired.");
    this.#registering.add(instanceName);
    try {
      const devices = await this.discover(signal);
      const device = devices.find((candidate) => candidate.instanceName === instanceName);
      if (device === undefined || device.commissioningMode === 0) {
        throw new MatterError("This device is no longer accepting pairing. Enable pairing and scan again.");
      }
      const request = selectedCommissioningRequest(code, device);
      return await this.#commission(request, true, signal);
    } finally {
      this.#registering.delete(instanceName);
    }
  }

  async #commission(
    request: CommissioningRequest,
    networkOnly: boolean,
    signal: AbortSignal,
  ): Promise<CommissionedNode> {
    signal.throwIfAborted();
    const { controller, config, handler } = this.requireRunning();

    // Only hand over stored credentials whose values are actually present.
    const wifi = config.getWifiCredentials(credentialId);
    const thread = config.getThreadCredentials(credentialId);
    const useRadio = !networkOnly && handler.bleEnabled;
    const credentials = {
      ...(useRadio && wifi?.ssid && wifi.credentials
        ? { wifiCredentials: { wifiSsid: wifi.ssid, wifiCredentials: wifi.credentials } }
        : {}),
      ...(useRadio && thread?.dataset
        ? { threadCredentials: { networkName: "", operationalDataset: thread.dataset } }
        : {}),
    };

    const pair = async (): Promise<NodeId> => {
      // Attestation certificates must be loaded before pairing.
      await controller.certificateService();
      // The stored node id counter can drift from the fabric; on a conflict,
      // take the next id.
      for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted();
        const nodeId = NodeId(await config.allocateNodeId((id) => handler.isNodeIdInUse(NodeId(id))));
        signal.throwIfAborted();
        try {
          const { nodeId: paired } = await handler.commissionNode({
            nodeId,
            onNetworkOnly: networkOnly,
            ...request,
            ...credentials,
          });
          return paired;
        } catch (err) {
          if (attempt >= maxNodeIdAttempts || !isIdentityConflict(err)) {
            throw err;
          }
          this.log.warn("matter node id already in use, retrying with the next", { nodeId: String(nodeId) });
        }
      }
    };

    const nodeId = await call(abortable(pair(), signal));
    const d = handler.getNodeDetails(nodeId);
    return { node_id: Number(nodeId), available: d.available, is_bridge: d.is_bridge };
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
/** Decodes a setup code and restricts commissioning to the selected advertisement. */
export function selectedCommissioningRequest(code: string, device: CommissionableDevice): SelectedCommissioningRequest {
  let passcode: number;
  let matches: boolean;
  try {
    if (code.startsWith("MT:")) {
      const payloads = QrPairingCodeCodec.decode(code);
      const payload = payloads[0];
      if (payloads.length !== 1 || payload === undefined) {
        throw new MatterError("Use the setup code for one device.");
      }
      passcode = payload.passcode;
      matches =
        payload.discriminator === device.longDiscriminator &&
        (payload.vendorId === undefined || device.vendorId < 0 || payload.vendorId === device.vendorId) &&
        (payload.productId === undefined || device.productId < 0 || payload.productId === device.productId);
    } else {
      const payload = ManualPairingCodeCodec.decode(code);
      passcode = payload.passcode;
      matches =
        payload.shortDiscriminator === device.longDiscriminator >> 8 &&
        (payload.vendorId === undefined || device.vendorId < 0 || payload.vendorId === device.vendorId) &&
        (payload.productId === undefined || device.productId < 0 || payload.productId === device.productId);
    }
  } catch {
    throw new MatterError("Invalid Matter setup code. Check the digits or paste the complete MT: QR payload.");
  }
  if (!matches) throw new MatterError("This setup code does not match the selected device.");
  const ip = device.addresses[0];
  return {
    passcode,
    longDiscriminator: device.longDiscriminator,
    ...(ip === undefined ? {} : { knownAddress: { ip, port: device.port } }),
  };
}

/** Whether an error (or any error in its cause chain) is a matter.js node id collision. */
function isIdentityConflict(error: unknown): boolean {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof MatterJsError && current.id === "identity-conflict") {
      return true;
    }
  }
  return false;
}
