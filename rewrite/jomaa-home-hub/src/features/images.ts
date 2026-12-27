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
    if (!this.picos) throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
    return this.picos;
  }

  async #picoInventory({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      const inventory = await this.#images().inventory();
      const names = new Map(this.health?.picos().map(({ uniqueId, name }) => [uniqueId, name]));
      const targets = inventory.targets.map((target) => ({
        ...target,
        name: (target.uniqueId && names.get(target.uniqueId)) ?? target.name,
      }));
      writeJSON(res, 200, { ...inventory, targets });
    } catch (error) {
      if (error instanceof PicoError) throw error;
      throw new PicoError(503, "USB discovery failed; check the imaging setup and retry");
    }
  }

  async #picoCatalog({ res }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      writeJSON(res, 200, await this.#images().imager.catalog());
    } catch {
      throw new PicoError(503, "Image options could not load; check the imaging setup and retry");
    }
  }

  async #picoState({ res, params }: RequestContext): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    try {
      writeJSON(res, 200, await this.#images().state(params[0] ?? ""));
    } catch (error) {
      if (error instanceof PicoError) throw error;
      throw new PicoError(503, "Installed settings could not load; retry or enter image settings manually");
    }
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
