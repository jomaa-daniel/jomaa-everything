import type { Hub, Desired } from "../hub.js";
import { RGB } from "../device.js";
import { readBody, withTimeout } from "../http/message.js";
import { Capability, type Router, type RequestContext } from "../http/router.js";
import type { Log } from "../log.js";
import type { Fields } from "../json.js";
import { runtime } from "../runtime-settings.js";

const keys = ["clientId", "revision", "on", "brightness", "colorTemperaturePct"];
function values(fields: Fields): Desired {
  return {
    clientId: fields.string("clientId") ?? "",
    revision: fields.int("revision"),
    brightness: fields.int("brightness"),
    colorTemperaturePct: fields.int("colorTemperaturePct"),
    on: fields.bool("on"),
  };
}
const timeout = (c: RequestContext) => withTimeout(c.signal, runtime.commandTimeoutMs);
export class LightRoutes {
  constructor(
    private readonly hub: Pick<Hub, "list" | "command" | "sync" | "state">,
    private readonly log: Pick<Log, "warn">,
  ) {}
  register(router: Router) {
    const { hub, log } = this;
    const api = router.json(Capability.Lights, "/api/targets");
    api.get("", () => ({ targets: hub.list() }));
    api.get("/{id}/state", (ctx) => hub.state(ctx.params[0] ?? "", timeout(ctx)));
    api.post("/{id}/sync", async (ctx) => {
      const fields = (await readBody(ctx.req)).only(...keys);
      return hub.sync(ctx.params[0] ?? "", values(fields), timeout(ctx));
    });
    api.post("/{id}/command", async (ctx) => {
      const fields = (await readBody(ctx.req)).only("color", ...keys);
      const { clientId, revision, ...wanted } = values(fields);
      const raw = fields.string("color");
      const target = ctx.params[0] ?? "";
      const failed = await hub.command(
        target,
        { ...wanted, color: raw === null ? null : RGB.parse(raw) },
        clientId,
        revision,
        timeout(ctx),
      );
      if (Object.keys(failed).length) log.warn("command partly failed", { target, failed });
      return { failed };
    });
  }
}
