# Hub architecture

The hub controls Matter devices and Govee lights through one HTTP API. It runs
at home, because Matter only works on the local network.

- **Languages.** The hub is TypeScript. Control scripts and repository deployment
  tools in `jomaa-deploy/` are Python.
- **Matter.** The hub runs the Open Home Foundation Matter controller
  (`@matter-server/ws-controller`) in its own process and calls it directly.
  The controller keeps a live copy of each node's attributes, so reading state
  costs nothing.
- **Network.** The hub runs natively and listens on localhost; only the
  Cloudflare tunnel exposes it.
- **Devices and rooms.** Every device implements one `Device` interface, and so
  do rooms. A room sends each command to all members at once; a failing bulb
  doesn't block the others, and failures are reported per device. Rooms can
  contain rooms.
- **Sync.** Sync checks every bulb and corrects only the fields that drifted.
  Levels are never corrected when the room should be off, so a sync can't
  relight a lamp.
- **Desired state.** The client owns the desired state. The hub tracks only the
  newest revision per client; a newer command from that client makes an older
  sync stand down.
- **Features.** Devices report what they can change. A Matter plug has no
  brightness, so brightness commands skip it and sync doesn't try to fix it.
- **Layout.** Devices and rooms are listed in `config.json`. Pairing a device
  doesn't add it to a room.
- **Login.** The hub exchanges valid credentials for a session token. The
  browser stores the session token in a cookie.
- **Updates.** Clients poll device state. Live I²C captures use server-sent events.
- **Govee.** The hub uses Govee's cloud API.

See [Web UI architecture](web-architecture.md) for the browser controllers, gateways, and request lifetimes.

## Shared edits when both sites run

The preview and production APIs register their own routes. Both read the same
device catalog, decode requests in `http/layout.ts`, and send typed edits to
`LayoutChanges`. Only startup attaches the two views. Neither application
imports the other application's routes.

The layout owner serializes changes to device types, assignments, rooms and
Matter membership. It checks the caller again at the head of the queue and
resolves the current inventory before writing. It prepares every attached view
before publishing any of them. An unsuccessful edit leaves the queue available
for the next request. Both sites also use one health store and the same
credential checks in `http/reports.ts`.
