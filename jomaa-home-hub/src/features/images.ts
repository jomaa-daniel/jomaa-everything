import { jsonBody } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { PicoError, type PicoRuns } from "../picos.js";
import type { HealthStore } from "../health/store.js";

export class ImageRoutes {
  constructor(
    private readonly picos: PicoRuns | null,
    private readonly health: HealthStore | null,
  ) {}

  get #runs() {
    if (!this.picos) throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
    return this.picos;
  }
  async #read<T>(failure: string, read: (runs: PicoRuns) => Promise<T>) {
    try {
      return await read(this.#runs);
    } catch (error) {
      if (error instanceof PicoError) throw error;
      throw new PicoError(503, failure);
    }
  }
  async #target({ req, params: [id = ""] }: RequestContext) {
    const runs = this.#runs;
    const body = await jsonBody(req, runs.settings.maxRequestBytes);
    return { runs, id, body };
  }
  register(router: Router) {
    const images = router.json(Capability.Devices, "/api/picos", { noStore: true });
    images.get("", () =>
      this.#read("USB discovery failed; check the imaging setup and retry", async (runs) => {
        const inventory = await runs.inventory();
        const names = new Map(this.health?.picos().map(({ uniqueId, name }) => [uniqueId, name]));
        const targets = inventory.targets.map((target) => {
          const name = target.uniqueId ? names.get(target.uniqueId) : undefined;
          return name === undefined ? target : { ...target, name };
        });
        return { ...inventory, targets };
      }),
    );
    images.get("/catalog", () =>
      this.#read("Image options could not load; check the imaging setup and retry", (runs) => runs.imager.catalog()),
    );
    images.get("/{targetId}/state", ({ params: [id = ""] }) =>
      this.#read("Installed settings could not load; retry or enter image settings manually", (runs) => runs.state(id)),
    );
    images.put("/{targetId}/configuration", async (context) => {
      const { runs, id, body } = await this.#target(context);
      return runs.configure(id, body);
    });
    images.post(
      "/{targetId}/flash",
      async (context) => {
        const { runs, id, body } = await this.#target(context);
        return { run: await runs.start(id, body) };
      },
      202,
    );
    images.get("/runs/{runId}", ({ params: [id = ""] }) => ({ run: this.#runs.get(id) }));
  }
}
