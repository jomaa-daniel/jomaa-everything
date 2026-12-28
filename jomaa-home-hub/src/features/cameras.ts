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

  #source() {
    if (this.cameras) return this.cameras;
    throw new CameraError(503, "Camera streaming is unavailable on this hub");
  }
  #cameraList({ res }: RequestContext) {
    const { id, name } = this.federation.local;
    const inventory = this.#source().inventory();
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { ...inventory, node: { id, name } });
  }
  #cameraMedia({ req, res, params: [id = "", name = ""], signal }: RequestContext) {
    return this.#source().media(req, res, id, name, signal);
  }
  #monitoring() {
    const service = this.cameras?.monitoring;
    if (service) return service;
    throw new CameraError(503, "Camera monitoring is unavailable on this hub");
  }
  async #cameraHistory({ url, params: [id = ""], signal, res }: RequestContext) {
    res.setHeader("Cache-Control", "no-store");
    const history = await this.#monitoring().history(id, url.searchParams.get("before"), signal);
    writeJSON(res, 200, history);
  }
  #cameraEventMedia({ req, res, params: [camera = "", event = "", file = ""], signal }: RequestContext) {
    return this.#monitoring().eventMedia(req, res, camera, event, file, signal);
  }
  #cameraRecording({ req, res, params: [camera = "", start = "", end = ""], signal }: RequestContext) {
    return this.#monitoring().recording(req, res, camera, start, end, signal);
  }
  #cameraSnapshot({ req, res, params: [camera = "", time = ""], signal }: RequestContext) {
    return this.#monitoring().snapshot(req, res, camera, time, signal);
  }
}
