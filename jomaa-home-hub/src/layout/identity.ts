import { CloudLight, MatterDevice, Reporter, type DeviceSource } from "./protocol.js";

/** Created from inventory entries. Only HTTP and storage use the encoded key. */
export class DeviceIdentity {
  private constructor(
    readonly source: DeviceSource,
    private readonly id: string | number,
    private readonly encode: () => string,
  ) {}
  static light(id: string) {
    if (!id.trim()) throw new Error("Missing light ID");
    return new DeviceIdentity(CloudLight.source, id, () => CloudLight.key(id));
  }
  static matter(id: number) {
    if (!Number.isSafeInteger(id) || id < 0) throw new Error("Invalid node ID");
    return new DeviceIdentity(MatterDevice.source, id, () => MatterDevice.key(id));
  }
  static reporter(id: string) {
    if (!id.trim()) throw new Error("Missing reporter ID");
    return new DeviceIdentity(Reporter.source, id, () => Reporter.key(id));
  }
  same(other: DeviceIdentity) {
    return this.source === other.source && this.id === other.id;
  }
  toJSON() {
    return this.encode();
  }
}
