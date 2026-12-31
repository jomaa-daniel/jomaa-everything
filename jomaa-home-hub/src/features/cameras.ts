import { Capability, type RequestContext, type Router } from "../http/router.js";
import { requireService } from "../http/message.js";
import type { Cameras } from "../cameras.js";
import type { Federation } from "../federation.js";

import { cameraPath } from "../video/config.js";
import { clip, snapshot } from "../video/recordings.js";

export class CameraRoutes {
  constructor(
    private readonly cameras: Pick<Cameras, "inventory" | "media" | "monitoring"> | null,
    private readonly federation: Pick<Federation, "local">,
  ) {}
  register(router: Router) {
    const source = () => requireService(this.cameras, "Camera streaming is unavailable on this hub");
    const history = () => requireService(this.cameras?.monitoring, "Camera monitoring is unavailable on this hub");
    const cameras = router.json(Capability.Cameras, cameraPath, { noStore: true });
    cameras.get("", () => {
      const { id, name } = this.federation.local;
      return { ...source().inventory(), node: { id, name } };
    });
    cameras.get("/{id}/history", ({ url, params: [id = ""], signal }) =>
      history().history(id, url.searchParams.get("before"), signal),
    );
    const stream = (path: string, send: (context: RequestContext) => Promise<void>, limit?: number) => {
      router.stream(cameraPath + "/{id}/" + path, Capability.Cameras, send, limit);
    };
    const limit = this.cameras?.monitoring?.config.history.maxMediaBytes;
    stream("hls/{file}", ({ req, res, params: [id = "", file = ""], signal }) =>
      source().media(req, res, id, file, signal),
    );
    stream(
      "events/{event}/{file}",
      ({ req, res, params: [id = "", event = "", file = ""], signal }) =>
        history().eventMedia(req, res, id, event, file, signal),
      limit,
    );
    stream(
      "recordings/{start}/{end}/" + clip.file,
      ({ req, res, params: [id = "", start = "", end = ""], signal }) =>
        history().recording(req, res, id, start, end, signal),
      limit,
    );
    stream("recordings/{start}/" + snapshot.file, ({ req, res, params: [id = "", start = ""], signal }) =>
      history().snapshot(req, res, id, start, signal),
    );
  }
}
