import { writeJSON } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { CameraError, type Cameras } from "../cameras.js";
import { type Federation } from "../federation.js";

export class CameraRoutes {
  constructor(
    private readonly cameras: Cameras | null,
    private readonly federation: Federation,
  ) {}

  register(routes: Router) {
    routes.get("/api/cameras", Capability.Cameras, (context) => {
      this.#cameraList(context);
    });
    routes.get("/api/cameras/{id}/hls/{file}", Capability.Cameras, (context) => this.#cameraMedia(context));
    routes.get("/api/cameras/{id}/history", Capability.Cameras, (context) => this.#cameraHistory(context));
    routes.get(
      "/api/cameras/{id}/events/{event}/{file}",
      Capability.Cameras,
      (context) => this.#cameraEventMedia(context),
      this.cameras?.monitoring?.config.history.maxMediaBytes,
    );
    routes.get(
      "/api/cameras/{id}/recordings/{start}/{end}/clip.mp4",
      Capability.Cameras,
      (context) => this.#cameraRecording(context),
      this.cameras?.monitoring?.config.history.maxMediaBytes,
    );
    routes.get("/api/cameras/{id}/recordings/{start}/snapshot.jpg", Capability.Cameras, (context) =>
      this.#cameraSnapshot(context),
    );
  }

  #cameraList({ res }: RequestContext): void {
    if (!this.cameras) throw new CameraError(503, "Camera streaming is unavailable on this hub");
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, {
      ...this.cameras.inventory(),
      node: { id: this.federation.local.id, name: this.federation.local.name },
    });
  }

  async #cameraMedia({ req, res, params, signal }: RequestContext): Promise<void> {
    if (!this.cameras) throw new CameraError(503, "Camera streaming is unavailable on this hub");
    await this.cameras.media(req, res, params[0] ?? "", params[1] ?? "", signal);
  }

  #monitoring() {
    if (!this.cameras?.monitoring) throw new CameraError(503, "Camera monitoring is unavailable on this hub");
    return this.cameras.monitoring;
  }

  async #cameraHistory({ req, res, params, signal }: RequestContext): Promise<void> {
    const query = new URL(req.url ?? "/", "http://hub").searchParams;
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, await this.#monitoring().history(params[0] ?? "", query.get("before"), signal));
  }

  async #cameraEventMedia({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().eventMedia(req, res, params[0] ?? "", params[1] ?? "", params[2] ?? "", signal);
  }

  async #cameraRecording({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().recording(req, res, params[0] ?? "", params[1] ?? "", params[2] ?? "", signal);
  }

  async #cameraSnapshot({ req, res, params, signal }: RequestContext): Promise<void> {
    await this.#monitoring().snapshot(req, res, params[0] ?? "", params[1] ?? "", signal);
  }
}
