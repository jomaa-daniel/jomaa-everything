import { writeJSON, jsonBody } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { PicoError, type PicoRuns } from "../picos.js";
import { type HealthStore } from "../health/store.js";

export class ImageRoutes {
  constructor(
    private readonly picos: PicoRuns | null,
    private readonly health: HealthStore | null,
  ) {}

  register(routes: Router) {
    routes.get("/api/picos", Capability.Devices, (context) => this.#picoInventory(context));
    routes.get("/api/picos/catalog", Capability.Devices, (context) => this.#picoCatalog(context));
    routes.get("/api/picos/{targetId}/state", Capability.Devices, (context) => this.#picoState(context));
    routes.put("/api/picos/{targetId}/configuration", Capability.Devices, (context) => this.#picoConfigure(context));
    routes.post("/api/picos/{targetId}/flash", Capability.Devices, (context) => this.#picoFlash(context));
    routes.get("/api/picos/runs/{runId}", Capability.Devices, (context) => {
      this.#picoRun(context);
    });
  }

  #images(): PicoRuns {
    if (this.picos) return this.picos;
    throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
  }

  async #load<T>(context: RequestContext, read: (images: PicoRuns) => Promise<T>, fallback: string) {
    context.res.setHeader("Cache-Control", "no-store");
    const images = this.#images();
    try {
      const result = await read(images);
      writeJSON(context.res, 200, result);
    } catch (cause) {
      if (cause instanceof PicoError) throw cause;
      throw new PicoError(503, fallback);
    }
  }
  #picoInventory(context: RequestContext) {
    return this.#load(
      context,
      async (images) => {
        const snapshot = await images.inventory();
        const names = new Map<string, string>();
        for (const item of this.health?.picos() ?? []) if (item.uniqueId) names.set(item.uniqueId, item.name);
        const targets = snapshot.targets.map((device) => {
          const label = device.uniqueId ? names.get(device.uniqueId) : undefined;
          return label === undefined ? device : { ...device, name: label };
        });
        return { ...snapshot, targets };
      },
      "USB discovery failed; check the imaging setup and retry",
    );
  }
  #picoCatalog(context: RequestContext) {
    return this.#load(
      context,
      (images) => images.imager.catalog(),
      "Image options could not load; check the imaging setup and retry",
    );
  }
  #picoState(context: RequestContext) {
    const [id = ""] = context.params;
    return this.#load(
      context,
      (images) => images.state(id),
      "Installed settings could not load; retry or enter image settings manually",
    );
  }
  async #picoConfigure({ req, res, params }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    const images = this.#images();
    const value = await jsonBody(req, images.settings.maxRequestBytes);
    writeJSON(res, 200, await images.configure(params[0] ?? "", value));
  }

  async #picoFlash({ req, res, params }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    const images = this.#images();
    const value = await jsonBody(req, images.settings.maxRequestBytes);
    writeJSON(res, 202, { run: await images.start(params[0] ?? "", value) });
  }

  #picoRun({ res, params }: RequestContext): void {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { run: this.#images().get(params[0] ?? "") });
  }
}
