import { ScopeId, type Scope } from "../accounts/access.js";
import type { Principal } from "../access/principal.js";
const html = "text/html; charset=utf-8";
const css = "text/css; charset=utf-8";
const js = "text/javascript; charset=utf-8";

/** The same page rule supplies account destinations and prefetch permissions. */
export class PageAccess {
  private constructor(
    readonly scopes: readonly Scope[],
    readonly permits: (user: Principal) => boolean,
  ) {}
  static readonly everyone = new PageAccess([], () => true);
  static readonly owner = new PageAccess([], (user) => user.session?.owner === true);
  static any(...scopes: [Scope, ...Scope[]]) {
    return new PageAccess(scopes, (user) => scopes.some((scope) => user.permits(scope)));
  }
}

/** The hub's pages by path, with file, access and display name. Each also accepts a trailing slash. */
export const pageFiles: Record<string, [string, PageAccess, string]> = {
  "/home": ["home.html", PageAccess.everyone, "Home"],
  "/cameras": ["cameras.html", PageAccess.any(ScopeId.Cameras), "Cameras"],
  "/accounts": ["accounts.html", PageAccess.owner, "Accounts"],
  "/join": ["join.html", PageAccess.everyone, "Create account"],
  "/secrets": ["secrets.html", PageAccess.owner, "Secrets"],
  "/debug": ["imaging.html", PageAccess.any(ScopeId.Devices, ScopeId.Pico), "Pico Debug"],
  "/debug/prototype": ["prototype.html", PageAccess.any(ScopeId.Devices), "Prototype board"],
  "/manage": ["manage.html", PageAccess.any(ScopeId.Manage, ScopeId.Devices), "Devices"],
  "/lights": ["lights.html", PageAccess.any(ScopeId.Lights), "Lights"],
};

/** The pages' scripts and styles by path. */
export const assetFiles: Record<string, [string, string]> = {
  "/cameras/app.js": ["cameras.js", js],
  "/cameras/controller.js": ["camera-controller.js", js],
  "/cameras/view.js": ["camera-view.js", js],
  "/cameras/style.css": ["cameras.css", css],
  "/cameras/player.js": ["video.min.js", js],
  "/cameras/player.css": ["video-js.css", css],
  "/home/base.css": ["style.css", css],
  "/home/ui.css": ["ui.css", css],
  "/home/ui.js": ["ui.js", js],
  "/home/style.css": ["home.css", css],
  "/home/accounts.css": ["accounts.css", css],
  "/home/accounts.js": ["accounts.js", js],
  "/home/nodes.js": ["nodes.js", js],
  "/home/json-client.js": ["json-client.js", js],
  "/home/request-scope.js": ["request-scope.js", js],
  "/home/prefetch.js": ["prefetch.js", js],
  "/home/host.js": ["host.js", js],
  "/accounts/app.js": ["accounts-page.js", js],
  "/join/app.js": ["join.js", js],
  "/secrets/app.js": ["secrets.js", js],
  "/secrets/style.css": ["secrets.css", css],
  "/debug/prototype-page.js": ["prototype-page.js", js],
  "/debug/wiring-draft.js": ["wiring-draft.js", js],
  "/debug/wiring-save.js": ["wiring-save.js", js],
  "/debug/pico-pins.js": ["pico-pins.js", js],
  "/debug/pointer-drag.js": ["pointer-drag.js", js],
  "/debug/sharing.js": ["sharing.js", js],
  "/debug/sharing.css": ["sharing.css", css],
  "/debug/prototype.js": ["prototype.js", js],
  "/debug/prototype-model.js": ["prototype-model.js", js],
  "/debug/prototype-config.js": ["prototype-config.js", js],
  "/debug/prototype.css": ["prototype.css", css],
  "/manage/pin-monitor.js": ["pin-monitor.js", js],
  "/manage/fan-control.js": ["fan-control.js", js],
  "/manage/wire-activity.js": ["wire-activity.js", js],
  "/manage/circuit.js": ["circuit.js", js],
  "/manage/imaging.js": ["imaging.js", js],
  "/manage/imaging.css": ["imaging.css", css],
  "/manage/app.js": ["manage.js", js],
  "/manage/controller.js": ["manage-controller.js", js],
  "/manage/device-catalog.js": ["device-catalog.js", js],
  "/manage/health.js": ["health.js", js],
  "/manage/picos.js": ["picos.js", js],
  "/manage/pico-controller.js": ["pico-controller.js", js],
  "/manage/picos.css": ["picos.css", css],
  "/manage/style.css": ["manage.css", css],
  "/lights/app.js": ["lights.js", js],
  "/lights/config.mjs": ["lights-config.mjs", js],
  "/lights/controller.mjs": ["lights-controller.mjs", js],
  "/lights/hub-gateway.mjs": ["lights-hub-gateway.mjs", js],
  "/lights/style.css": ["lights.css", css],
};

export const panelFiles = {
  "lights.html": "index.html",
  "lights.js": "app.js",
  "lights-controller.mjs": "controller.mjs",
  "lights-hub-gateway.mjs": "hub-gateway.mjs",
  "lights.css": "style.css",
};
export { html };
