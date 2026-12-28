import { HttpError, writeJSON, readBody, withTimeout } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { runtime } from "../runtime-settings.js";
import { InvalidCommandError, RGB, noChange, type Command } from "../device.js";
import { NotFoundError, type Desired, type Hub } from "../hub.js";
import { type Log } from "../log.js";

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
    const result = await this.#hubCall(() =>
      this.hub.state(params[0] ?? "", withTimeout(signal, runtime.commandTimeoutMs)),
    );
    writeJSON(res, 200, result);
  }

  async #command({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("on", "brightness", "colorTemperaturePct", "color", "clientId", "revision");
    const color = body.string("color");
    const id = params[0] ?? "";
    const failed = await this.#hubCall(() => {
      const cmd: Command = {
        ...noChange,
        on: body.bool("on"),
        brightness: body.int("brightness"),
        colorTemperaturePct: body.int("colorTemperaturePct"),
        color: color === null ? null : RGB.parse(color),
      };
      return this.hub.command(
        id,
        cmd,
        body.string("clientId") ?? "",
        body.int("revision"),
        withTimeout(signal, runtime.commandTimeoutMs),
      );
    });
    if (Object.keys(failed).length > 0) this.log.warn("command partly failed", { target: id, failed });
    writeJSON(res, 200, { failed });
  }

  async #sync({ req, res, params, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("clientId", "revision", "on", "brightness", "colorTemperaturePct");
    const want: Desired = {
      clientId: body.string("clientId") ?? "",
      revision: body.int("revision"),
      on: body.bool("on"),
      brightness: body.int("brightness"),
      colorTemperaturePct: body.int("colorTemperaturePct"),
    };
    const result = await this.#hubCall(() =>
      this.hub.sync(params[0] ?? "", want, withTimeout(signal, runtime.commandTimeoutMs)),
    );
    writeJSON(res, 200, result);
  }

  async #hubCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof NotFoundError) throw new HttpError(404, err.message);
      if (err instanceof InvalidCommandError) throw new HttpError(400, err.message);
      throw err;
    }
  }
}
