export const emptyFilter = "";

export function emptyFilters() {
  return { capability: null, group: null, status: null };
}

function valuesOrEmpty(values) {
  return values.length ? values : [emptyFilter];
}

function matchesFilter(values, filter) {
  return filter === null || valuesOrEmpty(values).includes(filter);
}

export class DeviceCatalog {
  types = [];
  groups = [];
  devices = [];
  matterConnected;
  #statuses = new Map();
  #statusDetails = new Map();

  load(catalog) {
    const types = new Map(catalog.types.map((type) => [type.id, type]));
    this.types = catalog.types;
    this.groups = catalog.groups;
    this.devices = catalog.devices.map((device) => ({
      ...device,
      groups: catalog.groups.filter((group) => device.groupIds.includes(group.id)).map((group) => group.name),
      assignedType: types.get(device.typeId) ?? null,
    }));
    this.matterConnected = catalog.matterConnected;
  }

  loadHealth(inventory) {
    this.clearHealth();
    const govee = inventory.goveeDevices.map((device) => {
      const key = "target:" + device.id;
      this.#statuses.set(key, device.status);
      this.#statusDetails.set(key, device);
      return { ...device, key, source: "govee", reportedType: device.type };
    });
    const matter = inventory.matterNodes.map((device) => {
      const key = "matter:" + device.nodeId;
      this.#statuses.set(key, device.available ? "online" : "offline");
      return {
        ...device,
        key,
        name: device.label || device.product || `Matter device ${device.nodeId}`,
        source: "matter",
        reportedType: device.type,
      };
    });
    const reporters = inventory.devices.map((device) => {
      const key = "health:" + device.id;
      this.#statuses.set(key, device.status);
      return { ...device, key, source: "health", reportedType: "Health reporter", capabilities: ["Health reporting"] };
    });
    this.groups = inventory.groups;
    this.devices = [...govee, ...matter, ...reporters].map((device) => ({
      ...device,
      typeId: device.assignedType?.id ?? null,
    }));
    this.matterConnected = inventory.matterConnected;
  }

  clearHealth() {
    this.#statuses.clear();
    this.#statusDetails.clear();
  }

  visible(search, filters) {
    const query = search.toLowerCase();
    return this.devices.filter((device) => {
      const { name, key, source, reportedType, assignedType, groups, capabilities } = device;
      return (
        [name, key, source, reportedType, assignedType?.name ?? "", ...groups, ...capabilities]
          .join(" ")
          .toLowerCase()
          .includes(query) &&
        matchesFilter(capabilities, filters.capability) &&
        matchesFilter(groups, filters.group) &&
        (filters.status === null || this.status(key) === filters.status)
      );
    });
  }

  filterChoices() {
    return {
      capability: this.devices.flatMap((device) => valuesOrEmpty(device.capabilities)),
      group: this.devices.flatMap((device) => valuesOrEmpty(device.groups)),
      status: [...this.#statuses.values()],
    };
  }

  status(key) {
    return this.#statuses.get(key);
  }

  statusDetail(key) {
    return this.#statusDetails.get(key);
  }

  statusCounts() {
    const counts = new Map();
    for (const state of this.#statuses.values()) counts.set(state, (counts.get(state) || 0) + 1);
    return counts;
  }
}
