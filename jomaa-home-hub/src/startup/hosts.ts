import type { IncomingMessage, ServerResponse } from "node:http";
import { previewHostname } from "../domain-settings.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export function splitHosts(production: Handler, preview: Handler): Handler {
  return (req, res) => {
    const host = req.headers.host?.replace(/:\d+$/, "").toLowerCase();
    const test = host === previewHostname;
    res.setHeader("X-Hub-Version", test ? "preview" : "production");
    if (test) res.setHeader("X-Robots-Tag", "noindex");
    (test ? preview : production)(req, res);
  };
}
