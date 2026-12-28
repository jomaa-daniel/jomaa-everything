import { writeJSON, readBody, withTimeout } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { runtime } from "../runtime-settings.js";
import { RGB, noChange, type Command } from "../device.js";
import { type Desired, type Hub } from "../hub.js";
import { type Log } from "../log.js";

import type { Fields } from "../json.js";
function levels(body: Fields) {
  return {
    on: body.bool("on"),
    brightness: body.int("brightness"),
    colorTemperaturePct: body.int("colorTemperaturePct"),
  };
}
export class LightRoutes {
  constructor(
    private readonly hub: Hub,
    private readonly log: Log,
  ) {}

  register(routes: Router) {
    routes.get("/api/targets", Capability.Lights, (context) => {
      this.#listTargets(context);
    });
    routes.get("/api/targets/{id}/state", Capability.Lights, (context) => this.#targetState(context));
    routes.post("/api/targets/{id}/command", Capability.Lights, (context) => this.#command(context));
    routes.post("/api/targets/{id}/sync", Capability.Lights, (context) => this.#sync(context));
  }

  #listTargets({ res }: RequestContext): void {
    writeJSON(res, 200, { targets: this.hub.list() });
  }

  async #targetState({ res, params, signal }: RequestContext): Promise<void> {
    const result = await this.hub.state(params[0] ?? "", withTimeout(signal, runtime.commandTimeoutMs));
    writeJSON(res, 200, result);
  }

  async #command({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("on", "brightness", "colorTemperaturePct", "color", "clientId", "revision");
    const color = body.string("color");
    const id = params[0] ?? "";
    const command: Command = {
      ...noChange,
      ...levels(body),
      color: color === null ? null : RGB.parse(color),
    };
    const failed = await this.hub.command(
      id,
      command,
      body.string("clientId") ?? "",
      body.int("revision"),
      withTimeout(signal, runtime.commandTimeoutMs),
    );
    if (Object.keys(failed).length > 0) this.log.warn("command partly failed", { target: id, failed });
    writeJSON(res, 200, { failed });
  }

  async #sync({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("clientId", "revision", "on", "brightness", "colorTemperaturePct");
    const want: Desired = { ...levels(body), clientId: body.string("clientId") ?? "", revision: body.int("revision") };
    const result = await this.hub.sync(params[0] ?? "", want, withTimeout(signal, runtime.commandTimeoutMs));
    writeJSON(res, 200, result);
  }
}
