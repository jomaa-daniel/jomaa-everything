import { Capability, type Router } from "../http/router.js";
import { requireService } from "../http/message.js";
import type { Cameras } from "../cameras.js";
import type { Federation } from "../federation.js";

import { clip, snapshot } from "../video/recordings.js";

export class CameraRoutes {
  constructor(
    private readonly cameras: Pick<Cameras, "inventory" | "media" | "monitoring"> | null,
    private readonly federation: Pick<Federation, "local">,
  ) {}
  get #source() {
    return requireService(this.cameras, "Camera streaming is unavailable on this hub");
  }
  get #history() {
    return requireService(this.cameras?.monitoring, "Camera monitoring is unavailable on this hub");
  }
  register(router: Router) {
    const access = Capability.Cameras;
    const root = "/api/cameras";
    const media = root + "/{id}";
    const limit = this.cameras?.monitoring?.config.history.maxMediaBytes;
    const cameras = router.json(access, root, { noStore: true });
    cameras.get("", () => {
      const { id, name } = this.federation.local;
      return { ...this.#source.inventory(), node: { id, name } };
    });
    cameras.get("/{id}/history", ({ url, params: [id = ""], signal }) =>
      this.#history.history(id, url.searchParams.get("before"), signal),
    );
    router.stream(media + "/hls/{file}", access, ({ req, res, params: [id = "", file = ""], signal }) =>
      this.#source.media(req, res, id, file, signal),
    );
    router.stream(
      media + "/events/{event}/{file}",
      access,
      ({ req, res, params: [id = "", event = "", file = ""], signal }) =>
        this.#history.eventMedia(req, res, id, event, file, signal),
      limit,
    );
    router.stream(
      media + "/recordings/{start}/{end}/" + clip.file,
      access,
      ({ req, res, params: [id = "", start = "", end = ""], signal }) =>
        this.#history.recording(req, res, id, start, end, signal),
      limit,
    );
    router.stream(
      media + "/recordings/{start}/" + snapshot.file,
      access,
      ({ req, res, params: [id = "", time = ""], signal }) => this.#history.snapshot(req, res, id, time, signal),
    );
  }
}
