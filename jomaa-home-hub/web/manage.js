import { ScopeId } from "../dist/access/protocol.js";
import { nodeURL, refreshNodePicker } from "/home/nodes.js";
import { updateUIHints } from "/home/ui.js";
import { createHealth } from "/manage/health.js";
import { PicoPanel } from "/manage/picos.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { DeviceCatalog, emptyFilter, emptyFilters } from "/manage/device-catalog.js";
import { ManageController } from "/manage/controller.js";
import { createDeviceGateway } from "./ui/devices/actions.js";
import { Workspace } from "./ui/devices/workspace.js";
import { mountDevices } from "./ui/devices/page.js";

const client = createJsonClient({ route: nodeURL });
const gateway = createDeviceGateway(client, (signal) =>
  refreshNodePicker([ScopeId.Manage, ScopeId.Devices], { signal }),
);
const controller = new ManageController({
  gateway,
  operations: new RequestScope(),
  createCatalog: () => new DeviceCatalog(),
});
mountDevices({
  controller,
  workspace: new Workspace(controller, emptyFilters),
  createHealth: (handlers) => createHealth(client, nodeURL, new RequestScope(), handlers),
  createImaging: (onDenied) => new PicoPanel(onDenied),
  emptyFilter,
  updateUIHints,
});
