import { jsonBody } from "../http/message.js";
import { Capability, type Router } from "../http/router.js";
import { PicoError, type PicoRuns } from "../picos.js";
import type { HealthStore } from "../health/store.js";

async function load<T>(read: () => Promise<T>, failure: string) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof PicoError) throw error;
    throw new PicoError(503, failure);
  }
}

export class ImageRoutes {
  constructor(
    private readonly picos: PicoRuns | null,
    private readonly health: HealthStore | null,
  ) {}
  get #images() {
    if (this.picos) return this.picos;
    throw new PicoError(503, "USB Pico imaging is unavailable on this hub");
  }
  register(router: Router) {
    const images = router.json(Capability.Devices, "/api/picos", { noStore: true });
    images.get("", () =>
      load(async () => {
        const inventory = await this.#images.inventory();
        const names = new Map(this.health?.picos().map((item) => [item.uniqueId, item.name]));
        const targets = inventory.targets.map((target) => ({
          ...target,
          name: (target.uniqueId ? names.get(target.uniqueId) : undefined) ?? target.name,
        }));
        return { ...inventory, targets };
      }, "USB discovery failed; check the imaging setup and retry"),
    );
    images.get("/catalog", () =>
      load(() => this.#images.imager.catalog(), "Image options could not load; check the imaging setup and retry"),
    );
    images.get("/{targetId}/state", ({ params: [id = ""] }) =>
      load(() => this.#images.state(id), "Installed settings could not load; retry or enter image settings manually"),
    );
    images.put("/{targetId}/configuration", async ({ req, params: [id = ""] }) => {
      const runs = this.#images;
      return runs.configure(id, await jsonBody(req, runs.settings.maxRequestBytes));
    });
    images.post(
      "/{targetId}/flash",
      async ({ req, params: [id = ""] }) => {
        const runs = this.#images;
        return { run: await runs.start(id, await jsonBody(req, runs.settings.maxRequestBytes)) };
      },
      202,
    );
    images.get("/runs/{runId}", ({ params: [id = ""] }) => ({ run: this.#images.get(id) }));
  }
}
