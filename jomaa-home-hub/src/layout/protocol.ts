/** The hub and browser use the same identifiers when serializing inventory and edits. */
export const Reporter = { source: "health", key: (id: string) => `health:${id}` } as const;
export const MatterDevice = { source: "matter", key: (id: number) => `matter:${id}` } as const;
export const CloudLight = { source: "govee", key: (id: string) => `target:${id}` } as const;
export type DeviceSource = (typeof Reporter | typeof MatterDevice | typeof CloudLight)["source"];

export enum TypeEdit {
  Create = "type.create",
  Rename = "type.rename",
  Delete = "type.delete",
}
export enum RoomEdit {
  Create = "group.create",
  Rename = "group.rename",
  Delete = "group.delete",
}
export enum DeviceEdit {
  Rename = "device.rename",
  Assign = "device.assign",
}
