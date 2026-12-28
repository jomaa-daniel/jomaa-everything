import { readBody, withTimeout } from "../http/message.js";
import { Capability, type Router } from "../http/router.js";
import { runtime } from "../runtime-settings.js";
import { RGB, noChange } from "../device.js";
import type { Hub } from "../hub.js";
import type { Log } from "../log.js";
import type { Fields } from "../json.js";

const controls = ["on", "brightness", "colorTemperaturePct", "clientId", "revision"];
function levels(body: Fields) {
  return {
    on: body.bool("on"),
    brightness: body.int("brightness"),
    colorTemperaturePct: body.int("colorTemperaturePct"),
  };
}
const deadline = (signal: AbortSignal) => withTimeout(signal, runtime.commandTimeoutMs);

export class LightRoutes {
  constructor(
    private readonly hub: Hub,
    private readonly log: Log,
  ) {}
  register(router: Router) {
    const lights = router.json(Capability.Lights, "/api/targets");
    lights.get("", () => ({ targets: this.hub.list() }));
    lights.get("/{id}/state", ({ params: [id = ""], signal }) => this.hub.state(id, deadline(signal)));
    lights.post("/{id}/command", async ({ req, params: [id = ""], signal }) => {
      const body = (await readBody(req)).only(...controls, "color");
      const color = body.string("color");
      const command = { ...noChange, ...levels(body), color: color === null ? null : RGB.parse(color) };
      const failed = await this.hub.command(
        id,
        command,
        body.string("clientId") ?? "",
        body.int("revision"),
        deadline(signal),
      );
      if (Object.keys(failed).length) this.log.warn("command partly failed", { target: id, failed });
      return { failed };
    });
    lights.post("/{id}/sync", async ({ req, params: [id = ""], signal }) => {
      const body = (await readBody(req)).only(...controls);
      const desired = { ...levels(body), clientId: body.string("clientId") ?? "", revision: body.int("revision") };
      return this.hub.sync(id, desired, deadline(signal));
    });
  }
}
