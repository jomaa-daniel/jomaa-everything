# jomaa-home-hub

[Architecture tree](architecture-tree.svg) · [How the hub handles a request](architecture.svg)

The deployed hub uses `--split-hosts`. Only the exact `previewHostname` in
[deploy.json](deploy.json) selects the rewritten UI and API. It shares the public
application paths and probes of the main site. All other hosts use the production
UI and API. Responses identify the handler in `X-Hub-Version`. A preview login
uses a separate browser cookie. **Both sites operate the same home.** Accounts,
devices, stored data, the Matter controller and USB imaging queue are shared.
Both APIs use one queue for changes to rooms, assignments and device types.
The hub prepares both views of a saved layout before publishing either view.
A layout change cancels pending light corrections for the replaced targets.

One hub for every light in the house, Matter or Govee. Send a command to a room
and it goes to every device in that room at once. A sync pass then checks each
device and fixes any that didn't change.

```
phone / web / hubctl.py
        │  HTTP (one API for every brand)
        ▼
   hub (TypeScript, one process)
   ├─ rooms, fan-out, sync
   ├─ Matter controller ──── Matter ───▶ Matter devices
   └─ Govee client ───────── HTTPS ───▶ Govee cloud ──▶ Govee lights
```

The hub runs the controller library from the
[Open Home Foundation Matter server](https://github.com/matter-js/matterjs-server)
(the one Home Assistant uses) inside its own process. The hub and the
controller call each other directly: commands go straight to the controller,
and the controller's live copy of each device's attributes is what the hub
reads for state. There is no separate Matter server or WebSocket.

## Deployment

[`../jomaa-deploy/`](../jomaa-deploy/README.md) installs and deploys the hub,
static sites, Cloudflare tunnel, routes, and DNS. The hub's own `deploy.json`
declares its service and verification checks. Verified pushes to `main` deploy
an exact repository revision through the signed receiver on jerry.

The hub's `.env`, `config.json`, and `data/` stay in the local checkout and
are linked into each release. The installer creates a private `.env` with a
generated password and an empty layout when these files are absent. Set
`GOVEE_API_KEY` in `.env` when using Govee. The public hub requires a password
of at least 12 characters. `config.example.json` shows the layout format.

```bash
python3 ../jomaa-deploy/deploy.py plan
python3 scripts/hubctl.py status
systemctl --user status jomaa-hub jomaa-cloudflared
journalctl --user -u jomaa-hub -f
```

After changing `.env` or `config.json`, restart `jomaa-hub.service`.
Its Matter controller restarts too; devices reconnect within seconds.
Back up `data/native/matter-data` to preserve the Matter fabric and
`~/.cloudflared` for tunnel credentials.

Bluetooth pairing uses adapter 0 over D-Bus; set `MATTER_BLUETOOTH_ADAPTER`
in `.env` for another adapter. Enable the Bluetooth service and adapter on
the host. Thread devices also need a Thread border router on the network.
Set `MATTER_LOG_LEVEL` (`debug`, `info`, `notice`, `warn`, `error`; default
`notice`) for Matter detail in the journal.

## Pico Debug

Open **Home → Pico Debug** or choose **Pico Debug** in the main navigation at
`/debug`. Select a Pico to open its wiring board. The page uses Wi-Fi for live
debugging and prefers it for reading and saving wiring. When Wi-Fi cannot
provide the wiring, a connected USB runtime board supplies it. **Needs imaging**
means the Pico has sent a health report and the hub has no wiring report.
Use **Open Pico Imaging** for USB flashing. This browser remembers the selected
Pico for your account and reopens it when available. Signing out clears the
selection.

When a Pico disconnects, you can keep editing its wiring and simulate the draft.
The browser saves disconnected edits for that Pico and account. After reconnecting,
choose **Save connections** to apply the draft or **Discard draft** to restore the
Pico’s saved signal assignments.

Add an MCP9808 or four-pin fan. Tap any connected pin to remove its wire.
Tap two free pins in either order or drag between them to connect. The first
SDA or SCL pin sets the I²C bus. **Save connections** sends the signal
changes to the Pico and restarts it.

Drag a part by its handle or focus the handle and use the arrow keys.
**Reset positions** restores the layout and keeps the wires. This browser
remembers positions and power wires for each Pico and account.

Connect sensor VDD to 3V3. Use the external supply for fan power. Connect fan GND directly to the supply return. Connect
sensor ground and the supply common ground to separate Pico GND pins. The power wires document physical connections
and stay in the browser. Use a driver for PWM and 3.3 V tach feedback.

Use the zoom controls to make room for extra parts. The pinned **Add parts** palette includes
DC and USB-C PD supplies, buck and boost converters, inline switches, extra fans,
I²C OLEDs and potentiometers. Enter the negotiated PD output or supply rating,
converter output and fan nameplate voltage and current. The diagram checks
ratings and shows the switch state. It cannot negotiate a physical PD profile,
measure current or set a real regulator. OLEDs use matching I²C pins and
potentiometer wipers use ADC inputs. Extra parts are saved locally.

Click a wire where you want to splice it. Choose **Series splice** or **Parallel branch** from the menu.
A series joint keeps a single path. A parallel joint adds a branch.
For a second load, branch the supply and the return separately. Insert a
switch or converter on a positive power lead. Connect converter returns
to the correct sides. The diagram totals the fan current on each supply.
It does not model converter losses or inrush. I²C and PWM branches share
the signal. Tach outputs and analog wipers cannot be joined in parallel.

The MCP9808 monitor reads its ambient temperature register, verifies its device
identity and reports Celsius. Select its SDA/SCL pins and
seven-bit address. GPIOs reserved for an external ESP8285 radio, unsupported I²C
pins and overlapping active connections are rejected by the UI and server. PWM
uses the existing four-wire fan driver and optional tachometer input.

Use **Power supply** for the fan and other loads. An incomplete draft stays editable. Only valid signal assignments can be saved to hardware.

USB configuration saves wiring and restarts the selected runtime Pico while
preserving its feature list, network credentials and other files. It needs
an image with wiring support; BOOTSEL boards must be imaged first. Wi-Fi saves
use the same installed-feature restrictions. Raw I²C logging and MCP9808 remain
separate image functions.

Firmware installation requires USB. The Pico reads its GPIO settings from `wiring.json` on startup.
Wi-Fi changes are persisted by the hub, delivered over the Pico's authenticated
HTTPS reporting connection and saved on the board before it restarts. The page
shows a queued revision until the Pico reports that revision with matching wiring.
Temperature readings and sensor errors come from device reports.

| Endpoint                                      | Behavior                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /api/devices/picos`                      | Wi-Fi Pico inventory, header mapping, radio reservations and wiring defaults.                                 |
| `GET /api/devices/{id}/configuration`         | Desired and reported wiring, revisions and MCP9808 observations.                                              |
| `PUT /api/devices/{id}/configuration`         | Queue validated `sensor` and `fan` wiring for an online Pico; requires Devices access and same-origin checks. |
| `PUT /api/picos/{targetId}/configuration`     | Save wiring on one USB runtime Pico without reflashing or changing its imaged functions.                      |
| `POST /api/devices/{id}/configuration/report` | Pico-only authenticated HTTPS report, installed features and next wiring command.                             |

`POST /api/picos/{targetId}/flash` accepts an optional `wiring` object matching the
selected MCP9808 and fan functions. `GET /api/picos/{targetId}/state` includes
saved wiring when the installed image has it. Defaults come from the imaging
component's settings and the configured Pico stream bus.

### Share a Pico board

The hub owner can choose **Share board** and select an existing account or
create a one-use invite. **Create link** saves a fixed copy of the displayed
drawing, including its unsaved wiring, simulation settings and OLED text.
Copy the link before closing the dialog. New recipients create an account
through the normal invitation flow. Existing recipients sign in with their
own account.

**Shared Pico boards** grants access only to copies assigned to that account.
Recipients can pan, zoom, operate switches and change voltage values. Their
changes reset on reload. Power checks use the copied wiring and simulated
outputs. The shared view has no live device access or wiring editor.
Use **Revoke** in **Share board** to remove a copy, or **Accounts** to
manage the account's permissions. Other permissions already granted to
that account remain independent.

### Simulate a Pico

Select a Pico and choose **Simulate board** to run the drawing as it stands,
including unsaved connections. Wiring edits stay on the same board. **Stop
simulation** restores hardware controls. Only **Save connections** applies
GPIO changes to the device. Simulation inputs and overrides stay local to
each drawing.

With no board selected, **Open simulator** opens a standalone drawing.
**Load example** resets that drawing. Turn the mock temperature slider,
select manual PWM or change connections to rerun the application. The simulator
shows the MCP9808 register, decoded temperature, fan command, and motor and tach
speeds. Physical device saves and live debug are unavailable in this mode.

The Devices-authorized `POST /api/devices/picos/simulate` runs the fixed Pico
application in a short-lived host Python process. A virtual clock advances
through a fan reporting interval. The firmware reads a simulated I²C register,
exchanges commands with a simulated hub, writes PWM and counts tach interrupts.
Each edit starts a new run. The automatic fan curve belongs to the virtual
hub. Its endpoints and ideal full-speed RPM come from the
[simulation settings](../jomaa-images/config.md). Missing temperature feedback
requests full duty in automatic mode.

The model assumes a linear motor response and nominal ratings when left blank.
Power and signal leads, switches, and incompatible ratings affect the result.
The **Pin monitor** shows inputs and outputs relative to the Pico for the
latest run. Expand **I²C register reads** for sensor address, register and
response bytes. Enter duty beside a PWM pin and choose **Send** to override
the default for every fan sharing that pin. **Follow default** restores
automatic or manual control. Tach readings show pulse counts and sample times.

**Load OLED example** replaces the simulator drawing with a powered display
and temperature sensor sharing SDA and SCL, plus a fan. **Send text** writes
the message to the display in the drawing. **Live readings** restores the
temperature and fan dashboard. **Clear** blanks the screen. Click the display
to change its address. Each powered display on a shared bus needs a distinct
address. The display profile comes from `simulation.oled` in the
[image configuration](../jomaa-images/config.md).

The browser models the display pixels and potentiometer wiper voltage from
the simulated wiring. The simulation does not emulate a display controller
or RP2040 processor, negotiate USB-C power or verify electrical safety.

### Live pin readings

Select the Wi-Fi connection at `/debug` and choose **Start debug**.
The charts use the connections reported by the Pico. Save a draft and wait for
the applied revision before testing different pins. **Sample log** shows the
timestamped MCP9808 ambient register and temperature, I²C failures, PWM
duty and frequency, and tach input level and edge counts. RPM uses the
pulse count across the visible time window. A flat tach trace can mean a
stopped fan or disconnected feedback. PWM readings come from the controller.
Use an oscilloscope to check the electrical waveform.

The browser renews the capture via `POST /api/devices/{id}/debug` with Devices
access. The Pico sends bounded batches with its authenticated wiring reports.
The hub keeps a rolling window in memory for the current boot and wiring
revision. **Stop debug**, switching Picos or hiding the page ends viewing.
Sampling expires when no viewer renews it. The [debug settings](../jomaa-images/config.md)
control timing and buffer sizes. Install the debug-capable image over USB.

## USB Pico imaging

The Devices page's Imaging tab lists connected Picos by their registered device
name when the hub can match their hardware ID.
Selecting a Pico opens its imaging panel in a cell beside the card, on the same
page, or below it on narrow screens. The panel loads the functionality catalog
from `jomaa-images` and starts a confirmed clean flash of one Pico physically
attached to the hub server.
Runtime boards preselect their installed functions and saved Wi-Fi settings.
Reading those settings briefly interrupts the selected board and restarts it.
The saved password stays on the host and Pico; clear **Use saved Wi-Fi settings**
to supply a different network or radio. BOOTSEL boards use catalog defaults.
The image can include health reporting, Wi-Fi, internal temperature readings,
active raw I²C logging and PWM fan control with tachometer feedback.
Health requires Wi-Fi. I²C and fan control require both.
See [sensor and fan pins](../jomaa-images/README.md#sensor-and-fan-pins) for SDA, SCL, PWM and tach wiring.

Imaging runs continue when the panel closes. The panel displays progress and
per-function evidence from the installed startup after reset. The version history
below the panel lists the selected Pico's dashboard runs newest first, with the
requested functions and verification result. A copy alone does not pass
verification. The component's [README](../jomaa-images/README.md) describes
USB permissions, TLS trust and the verification contracts; its
[settings](../jomaa-images/config.md) configure host commands, limits and retention.

| Endpoint                           | Behavior                                                                                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/picos`                   | Server USB targets with per-target imaging history, active run ID, and configured polling interval.                                                                                                                  |
| `GET /api/picos/catalog`           | Function IDs, labels, descriptions, defaults, dependencies and default radio.                                                                                                                                        |
| `GET /api/picos/{targetId}/state`  | Installed functions and saved network/radio, without passwords or device credentials.                                                                                                                                |
| `POST /api/picos/{targetId}/flash` | Starts a run for `features` and `wifi`: `ssid`, `password` and `transport`, or `null` without Wi-Fi. A null password reuses the matching runtime board's saved credentials before erasure. Returns the accepted run. |
| `GET /api/picos/runs/{runId}`      | Safe run status and selected function results/evidence.                                                                                                                                                              |

These routes require Devices access. Flash requests require the existing
same-origin checks and permit neither executable nor device paths from the
browser. Wi-Fi passwords travel only in the request body and private prepared
configuration. The imaging settings cap the number of runs retained per Pico.
Interrupted runs fail on hub restart.

## Local development

From `jomaa-home-hub/`, create the local config and secrets, then run:

```bash
cp config.example.json config.json
cp .env.example .env
python3 scripts/hubctl.py dev
```

Edit the layout and password before starting. `hubctl.py dev` installs pinned
dependencies, builds the hub, and runs it until Ctrl-C. Development Matter
state lives in `data/matter`.

## Home page

`https://jomaa.org/home` links to lights, devices, accounts, and secrets. The hub serves the page at `/home` and its CSS under
`/home/`; edit `web/home.html` to add another page. It needs no session.

### Link prefetching

Every hub page except the light panel loads `/home/prefetch.js`. Once the
browser is idle after the page loads, the script asks `GET /api/prefetch`
for the pages the visitor can open, most-clicked first, with the stylesheets,
scripts and imported modules each page loads. It then prefetches each
same-origin page the current page links to, along with that page's files,
skipping files the current page already loaded. It keeps at most
`prefetch.concurrency` requests in flight (see [`settings.md`](settings.md)).
Signed-out visitors get every page, since each one has its own sign-in form;
a signed-in account gets only the pages its scopes open. Nothing is
prefetched when the browser asks to save data. Browsers without
`<link rel="prefetch">` fetch the files into the HTTP cache instead.

Following a same-origin link, by click or middle click, sends
`POST /api/clicks` with the page's path. The hub counts clicks per page in
`prefetch.databaseFile`, beside the health database, and accepts only hub page
paths from same-origin requests.

Pages and their files are served with `Cache-Control: no-cache` and a content
`ETag`, and the hub answers `304 Not Modified` while a file is unchanged.
The hub rewrites every stylesheet, script and module reference in the pages and
their scripts to carry the file's content version, such as
`/home/prefetch.js?v=<version>`, and `/api/prefetch` lists those URLs. A
changed file gets a new URL, so a browser that keeps scripts and styles in its
cache never pairs a new page with an old file. Chrome opens a prefetched copy
for five minutes without asking the hub again.

The locally managed Cloudflare tunnel also routes hostname `jomaa.org`, paths `/`,
`/home`, `/manage`, `/lights`, `/accounts`, `/join`, `/secrets` (including assets), and the pages' API requests to the hub on port 8080. Its proxied DNS record
points to the same tunnel as `hub.jomaa.org`. The apex `/` redirects to `/home`;
the hub subdomain's `/` opens Devices.

The preview Accounts page sends the selected account’s quoted creation time
in `If-Match` when it changes grants or deletes the account. A stale tag
returns HTTP 412. The page reloads the directory without replaying the edit.
Requests without a tag address the current holder of the username.

## Device organization

`https://jomaa.org/manage` manages custom device types, groups, and assignments
for configured Govee lights, paired Matter devices, and health reporters. It
needs the owner or an account with the `manage` or `devices` scope. The
organization API requires `manage`. The `devices` scope allows health checks,
diagnostics and setting or clearing a Matter device’s group from its details
pane. The Devices
tab opens a compact inventory and a Details pane with renaming, groups, and
connection facts. The pencil beside the name opens an input and Save button;
saving returns to the name and pencil. Health logs, raw I²C logs, report settings,
and credentials expand within that pane. Filters select capabilities, groups,
and status. Details refresh updates status and the displayed history. Group changes save immediately. The Types and Groups
tabs create, rename, and delete categories and groups. Add device opens Matter
discovery and health reporter enrollment. The Imaging tab manages USB Picos.
Arrow keys select device rows, Enter opens Details, `/` focuses search, and
Escape returns to the list or cancels a rename. On phones, Details replaces the
inventory and provides a return button. The bottom bar shows keyboard commands
and save results.
The dark palette, titled panes, and focus indicators are described in
[Organization design](docs/organization-design.md).

Types have distinct colors; assigning a
custom type changes the inventory category while hardware types and capabilities
stay device-reported. Deleting a type clears its assignments.

Groups are the configured rooms. Assigning lights updates their room membership
and the hub's light controls without restarting the controller. Reporting-only
devices have group membership for organization. Deleting a group removes its
memberships. Types and reporting-only memberships persist in
`data/organization.sqlite`; light memberships persist in `config.json`.

The device inventory uses column filter dropdowns for type, capabilities,
group, and status.

## Web light controller

`https://jomaa.org/lights` controls rooms, one at a time. It does not control
individual devices. It needs the owner or an account with the `lights`
scope. Power, brightness, white
temperature, and color use the hub's HTTP API. Controls appear
according to the selected room's capabilities. Brightness, temperature, and
color changes turn the room on. The power button turns the room off if any
responding light is on. Otherwise it turns the room on. The page shows each
command as it is applied, lists failures by device name, and reads states
when it becomes visible and every minute. Govee lights reported offline
appear among the failures even when the cloud returns a saved power state.

The bottom row selects one room. Changing the selection reads its state
without changing lights. A dot per member device shows it on, off, updating,
or not answering.

The panel source lives in `../jomaa-static-pages/device-panel/`. The hub build
includes its HTML, JavaScript, and styles; releases
package the panel from the same repository revision as the API.

[`deploy.json`](deploy.json) declares the hub's deployment module, including
the `jomaa.org` path route for the home
page, light panel, account pages, sign-in, and target API. The deployment workflow validates
this routing with cloudflared and applies it automatically.

The deployment tunnel serves the hub over HTTPS. Sign-in is rate limited: 5
wrong passwords per address every 15 minutes, and 50 across all addresses.

## Accounts

The owner signs in with the hub password from the private `.env`, leaving the
username blank. The owner can open every page and is the only one who can
invite people and change permissions. Management scripts sign in as the owner.

`/accounts` lists accounts and invite links in one table. A link and the account
it created share a row; accounts without a retained link have their own row.
Inspect opens Details for that row. Create link selects a new link and opens
its access choices. Its share URL has the path `/join#<token>` on the app's
hostname from `deploy.json.routes` and is shown in its Details until the page
reloads. Each link creates one account and starts with the expiry from
`accounts.inviteLifetimeDays`.

Link details show account creation, the account's name and creation time,
expiration, and a daily access chart with lifetime totals. Daily counts
use UTC and the window in `accounts.inviteChartDays`; the expiration editor uses
the viewer's local timezone. Refresh retrieves the latest account and access
information. Opens are counted when the invite page checks its token, including
repeated openings and attempts after a link becomes unusable. Account creation
and owner inspection do not add opens. The daily counts are also available as
an accessible table.

The expiration date of an unused link can be shortened or extended. Extending
an expired link makes it usable again. Used and revoked links cannot change
expiration, and each link creates at most one account. Link history and the
created account's name remain available after expiration, revocation, or account
deletion. The token stays in the URL fragment, so it never reaches the
tunnel or the hub's logs.

Opening a link shows a form for a username (3 to 32 lowercase letters, digits,
dots, dashes, or underscores) and a password within
`accounts.passwordLength`. Creating
the account receives the link's configured grants and leaves the browser's
current session unchanged. The completion screen offers sign-in actions for
the pages and homes granted by the invitation. Choosing one signs in as the
newly created account and opens those controls. An account without grants is
told to ask the owner for access.

Access choices are shown in Details for the selected row. An unused link's
"Access included in this link" choices save immediately and set the grants for
the account it creates. Used and revoked links show their original grants as
read-only information. "Account access" edits the existing account's current
grants, also saving immediately. Account-only rows show account access without
link controls. Create link selects the new row and opens its access choices;
its share URL and Copy link action are shown only for that selected link.
Deleting an account uses its row's Delete account action.

| Scope     | Grants                                                                                    |
| --------- | ----------------------------------------------------------------------------------------- |
| `lights`  | `/lights` and the target API                                                              |
| `devices` | `/devices`, health reports, device credentials, Matter pairing and Matter group selection |
| `manage`  | `/manage`: types, groups, and assignments                                                 |

Changes apply to signed-in accounts on their next request. Deleting an account
signs it out everywhere. Accounts sign in on `/lights`, `/devices`, and
`/manage` with their username and password; a page they lack the scope for
says so and offers sign-in again. Signing in ends the session it replaces.
Accounts, password hashes (scrypt), scopes, invite history, daily opens, and sessions persist
in `accounts.databaseFile` beside the health database. Signing in with the
hub password starts a random owner session in the same database, bound to the
current password, so changing `HUB_PASSWORD` ends every owner session. Sessions
last `accounts.sessionLifetimeDays`, each account and the owner keep their
newest `accounts.sessionsPerAccount`, sign-out ends the session, and only token
hashes are stored. These settings are in [`settings.json`](settings.json),
described in [`settings.md`](settings.md). Owner and account sign-in failures
are rate limited separately, and each attempt counts before its password is
checked. Once all clients together reach the global failure budget, clients
that already failed wait while others still get a first try. Sign-in and
sign-out refuse cross-site requests.

Requests through the Cloudflare tunnel over plain HTTP are redirected to HTTPS
when they read a page or asset and refused otherwise, before any password or
token is used. HTTPS responses through the tunnel carry
`Strict-Transport-Security` with `hstsMaxAgeSeconds` from
[`../jomaa-deploy/config.json`](../jomaa-deploy/config.json).

## Secrets

`/secrets` on the hub views and edits the environment files listed in
`secrets.envFiles`, resolved from the release the hub runs in, where each is a
link to the real file in jerry's checkout. Only the owner can open it; there is
no scope for it. The Secrets API refuses every request that comes through the
Cloudflare tunnel, and the jomaa.org route leaves the page out, so it works only
from the home network or the tailnet, at the hub's own address. Each file's keys are listed in file order with masked values.
Reveal, Save and Redeploy ask for the hub password again; wrong passwords count
toward the owner sign-in rate limit.

Edits stay on the page until saved. Keys are capital letters, digits and
underscores, starting with a letter; values are one line. `HUB_PASSWORD` keeps
at least `hubPasswordMinLength` characters from
[`../jomaa-deploy/config.json`](../jomaa-deploy/config.json) and can't be
deleted. Saving keeps comments, blank lines and key order, appends new keys,
and replaces the link's target atomically with the same file mode.

Saved changes apply on the next deploy, which restarts the hub when its `.env`
changed and runs the tailnet command every time. After a save, Redeploy now
reruns the latest push run of the `github.workflow` workflow on `main` and
follows it until it finishes, waiting while the hub restarts. Redeploy uses
the GitHub CLI login on jerry: on each request the hub runs `secrets.ghCommand`
with `auth token`, without a shell and within `github.timeoutSeconds`, and
sends the printed token to GitHub. The login's token needs the Actions
repository permission set to read and write on the `repo` repository. When the
command is missing, fails or prints nothing, the Redeploy button is disabled
and the redeploy API answers 409 with the reason. The token is never shown or
logged.

## Compare two hub builds

Use two clean checkouts. In each `jomaa-home-hub` directory run `npm ci` and
`npm run build`. From the candidate hub, pass the absolute path of the other
built hub and an unused output directory.

```sh
npm run test:parity -- --baseline "$REFERENCE_HUB" --output "$EVIDENCE"
```

The test runner executes the same reference Playwright suite against each
build's API and browser assets. It loads the other build from its own checkout.
Use `--baseline-only` or `--candidate-only` to isolate a failure. The selector
exists only in the test process. Neither build needs a public hostname.

The paired run compares desktop, phone, narrow and zoomed screenshots. It
switches the running API and pages on one loopback origin, verifies that an
owner session survives the switch and that logout still applies after switching
back, and checks that an offline Pico draft survives both ways without a write.
Separate tests reopen temporary SQLite files and a copy of the example layout
in both directions. These tests never need a production database or device.
A failed scenario or screenshot difference exits with an error. Inspect the
matched files in `baseline` and `candidate` under the output directory.

## Browser check

`npm run test:browser` drives the invite, join, permission and Secrets pages in
Chrome against the real API and built pages, with a fake light, temporary env
files, a fake GitHub CLI and a fake GitHub API. It uses the installed
Google Chrome (`channel: "chrome"`); CI runs it as a declared check.

The integrated Pico configuration tests run the built UI against the real HTTPS
API, account authentication, `PicoRuns` and on-disk SQLite storage. USB operations
use a simulated `PicoImager`; a simulated Wi-Fi Pico enrolls and sends
credential-authenticated health and configuration reports over local HTTPS.
Browser API requests reach the production handlers. External browser requests
are blocked.

These tests cover account and owner sign-in, USB saves and operation locking,
backend feature/pin validation, Wi-Fi queued and acknowledged changes, image
feature changes, and persistence after reopening the backend database. The
fixture server, certificates and simulated device files are removed after each
test. The same browser command includes these scenarios.

Set `JOMAA_UI_SCREENSHOTS` to an existing output directory to capture desktop
and phone views of the tested flows. Actions publishes these test-fixture
images in the `hub-ui-screenshots` artifact for visual review.

## Register lights

Run `scripts/onboard_lights.py` on the hub machine, from the `jomaa-home-hub`
directory. It uses the local `.env`, validates entries with the hub's config
parser, adds the light to `config.json`, and restarts `jomaa-hub.service`.
It checks that the light and room appear in the API and reads the light's
state. Registration never sends power, brightness, or color commands.

```bash
python3 scripts/onboard_lights.py
```

Choose Govee or Matter, select a discovered light, and select an existing room,
create a room, or choose no room. The script uses the discovered display
name and generates a unique target ID. Select Save and activate to register it,
or cancel. Already registered lights and unsupported devices are excluded from
the light selector.

Discovery refreshes private metadata files at
`data/light-inventory/govee.json` and `data/light-inventory/matter.json`.
These contain Govee models, addresses, names, and capabilities, or Matter node
information and endpoints. Selecting a light uses that discovery response;
addresses, SKUs, and temperature ranges do not need to be entered. Cancelling
retains the inventory without changing the configured lights.

### Govee

Add the device to your Govee account with the Govee app first. Set the account's
`GOVEE_API_KEY` in the hub's private `.env`, then run:

```bash
python3 scripts/onboard_lights.py govee
```

Select the light by its Govee app name. The script reads the SKU, display name,
and white temperature range from Govee. Supported Govee lights expose power,
brightness, RGB color, and adjustable white temperature.
`discover govee` saves and prints the account inventory with registration and
support information.

### Matter

To select an existing node or pair a new device, run:

```bash
python3 scripts/onboard_lights.py matter
```

Select Pair a new Matter device and put it in
pairing mode. Pairing uses the local IP network by default. The script prompts
privately for the manual setup code or `MT:` QR payload. After pairing it discovers
the node's display name and light endpoints. Connect with `ssh -t jerry` for
interactive prompts. Devices shared from Apple Home or Google Home use
the pairing code from that app's sharing window. Explicit `--wifi` and `--thread`
options use Bluetooth and prompt privately for their credentials.

Scan for Matter devices advertising on the hub's local network:

```bash
python3 scripts/onboard_lights.py discover matter --commissionable
```

Discovery uses mDNS over IP and does not pair devices or use Bluetooth. A device
must already be on the network; enable pairing or sharing in its current app.
Advertisements include the device name when provided, vendor/product IDs,
addresses, discriminator and commissioning mode. Registration still needs the
setup code to authenticate the device.

For repeatable registration without menus, prompt privately for just the setup code:

```bash
python3 scripts/onboard_lights.py matter --pair
```

For automated registration, supply one setup-code line on stdin:

```bash
python3 scripts/onboard_lights.py matter --code-stdin < /path/to/private/setup-code
```

This pairs over the network, discovers the name and light endpoint, registers
an individual target, restarts the hub and verifies its state. Use `--room` to
assign a room and `--id` or `--name` to override the discovered values. Setup
codes accept printed hyphens and stay out of config and output.

To list or register a node already paired with this hub:

```bash
python3 scripts/onboard_lights.py discover matter
python3 scripts/onboard_lights.py matter --node-id 7 --id desk-lamp \
  --name 'Desk Lamp' --room office
```

The hub's node listing includes `lightEndpoints`, the endpoints exposing an
OnOff attribute. The script selects the endpoint when there is exactly one;
use `--endpoint 2` when a node has multiple lights or plugs. Each endpoint can
have its own target ID. Matter discovery requires the current hub build.

### Registration options

Explicit options support automated registration:

```bash
python3 scripts/onboard_lights.py govee --device 'AA:BB:CC:DD:EE:FF:00:11' \
  --id desk-lamp --room living-room
python3 scripts/onboard_lights.py matter --pair --id desk-lamp \
  --name 'Desk Lamp' --room office --room-name Office --wifi MyNetwork
```

IDs use lowercase letters, digits, and dashes. `--name` overrides the discovered
name. `--room` joins an existing room; a new room also needs `--room-name`.
When the device and ID are explicit, omit room options for an individual light.
Duplicate target IDs and duplicate physical lights are rejected.

`--dry-run` supports the selectors and prints the proposed layout without
pairing, saving discovery metadata or credentials, writing files, or restarting.
With `matter --pair`, the preview shows a
placeholder node and endpoint; these are discovered during pairing.
`--restart none` saves the layout for a manual restart. `--hub-dir PATH`
selects another local installation, and `--url URL` selects its API; put these
two options before the subcommand. The installation needs a built `dist/`
directory and Node.js.

Config writes are atomic, keep deployment symlinks intact, and refuse concurrent
onboarding or edits. Setup codes and credentials stay out of the layout and
command output. If pairing succeeds but registration fails, the printed node ID
can be used with `--node-id` to finish. A saved registration remains in the
config if restarting or verifying state fails; inspect the service logs and
restart the hub after correcting the problem.

## Matter pairing commands

```bash
python3 scripts/hubctl.py wifi MyNetwork            # once, for Wi-Fi devices
python3 scripts/hubctl.py thread <hex dataset>      # once, for Thread devices
python3 scripts/hubctl.py commission MT:Y.K9042C00KA0648G00
```

`hubctl.py commission` pairs without registering a target and prints the node
ID. Register it with `onboard_lights.py matter --node-id <id>`.

Brand-new Wi-Fi and Thread devices pair over Bluetooth. The deployed hub uses
BlueZ over D-Bus. Without Bluetooth,
use `--network-only` for devices already on your network, for example one
shared from Apple Home or Google Home.

## API

Every request except `/healthz`, `/api/login`, `/api/logout`,
`/api/invites/check`, and `/api/join` needs `Authorization: Bearer <token>` or
the login cookie. The owner can use every route. Accounts need the route's
scope (`lights` for targets, `devices` for Matter and `/api/devices`, `manage`
for `/api/manage`) on the selected node and get 403 without it. Invite, account
and Secrets routes are owner-only. The shared catalog's `routing` policy
determines the source of each capability's target. Lighting requests from an
account use its one assigned node and reject `node` query overrides; the owner
may select any enabled node allowing the capability with `node` and otherwise
uses the gateway. Request-routed capabilities accept a granted `node` query
parameter and otherwise use the first enabled node granting that scope.
`/api/nodes` lists the caller's installations, routing policies and whether
the caller is the owner.

The shared [node catalog](../jomaa-deploy/nodes.md) defines installations,
capability policies, Cloudflare destinations, and deployment modules. The
Accounts page sets grants per home and includes selected grants in each
invitation. Lighting access is a single home choice in account and unused-link
Details. The light panel opens an account's assigned installation directly and
names that home; the owner's light panel offers a home selector when more than
one home allows lighting. Device pages offer a home selector for request-routed
capabilities. Restricted nodes
accept only signed gateway requests for their configured capabilities and
the exact public routes in their policy. Their deployment receivers use a
separate signing secret.

| Method | Path                          | Body                                                                      | Does                                                                                                                        |
| ------ | ----------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/login`                  | `{"password"}` or `{"username","password"}`                               | owner or account sign-in; returns `{"token"}` and sets a cookie                                                             |
| POST   | `/api/logout`                 |                                                                           | clears the cookie and ends an account session                                                                               |
| GET    | `/api/session`                |                                                                           | `{"owner","username","scopes"}` for the caller                                                                              |
| POST   | `/api/invites/check`          | `{"token"}`                                                               | records an opening of a known link; returns `expiresAt` and `passwordLength`, 404 when invalid, used, expired, or revoked   |
| POST   | `/api/join`                   | `{"token","username","password"}`                                         | creates an account with the invitation's grants                                                                             |
| GET    | `/api/invites`                |                                                                           | retained links with status, account creation information, and expiration                                                    |
| POST   | `/api/invites`                | `{"grants":[{"node","scopes"}]}`                                          | creates an invite; returns `{"invite","token"}`                                                                             |
| GET    | `/api/invites/{id}`           |                                                                           | owner-only `{"invite","account","activity"}`; daily UTC counts, lifetime total, last opening and chart window               |
| PATCH  | `/api/invites/{id}`           | `{"expiresAt"}`                                                           | owner-only expiration edit using epoch milliseconds; must be after creation; 409 for used or revoked links                  |
| PUT    | `/api/invites/{id}/grants`    | `{"grants":[{"node","scopes"}]}`                                          | owner-only access edit for unused links; 409 for used or revoked links                                                      |
| DELETE | `/api/invites/{id}`           |                                                                           | revokes an invite                                                                                                           |
| GET    | `/api/accounts`               |                                                                           | accounts, retained links, the scope list and available nodes                                                                |
| PUT    | `/api/accounts/{user}/grants` | `{"grants":[{"node","scopes"}]}`                                          | replaces an account's grants                                                                                                |
| GET    | `/api/nodes`                  |                                                                           | installations, routing policies and owner status for the caller                                                             |
| GET    | `/api/host`                   |                                                                           | owner-only `{"hostname","addresses":[{"interface","address"}]}`: the server's non-loopback IPv4 addresses, shown on `/home` |
| DELETE | `/api/accounts/{user}`        |                                                                           | deletes an account and its sessions                                                                                         |
| GET    | `/api/secrets`                |                                                                           | each env file's keys in file order with masked values, and whether redeploy is available                                    |
| PUT    | `/api/secrets`                | `{"file","changes","password"}`                                           | applies `changes`: `{"key","value"}` sets or adds, `{"key","delete":true}` deletes                                          |
| POST   | `/api/secrets/reveal`         | `{"file","key","password"}`                                               | returns `{"value"}`                                                                                                         |
| POST   | `/api/secrets/redeploy`       | `{"password"}`                                                            | reruns the latest push run of the deploy workflow on `main`; returns `{"id","url","attempt"}`                               |
| GET    | `/api/secrets/redeploy/{id}`  |                                                                           | the run's `attempt`, `status` and `conclusion`                                                                              |
| GET    | `/api/targets`                |                                                                           | every device and room, with what each can do                                                                                |
| GET    | `/api/targets/{id}/state`     |                                                                           | room summary plus each device's state                                                                                       |
| POST   | `/api/targets/{id}/command`   | `{"on","brightness","colorTemperaturePct","color","clientId","revision"}` | 200 with `failed`: each device that didn't take it, with the reason; empty when all did                                     |
| POST   | `/api/targets/{id}/sync`      | `{"on","brightness","colorTemperaturePct","clientId","revision"}`         | fixes devices that drifted, returns `synchronized`                                                                          |
| GET    | `/api/matter/nodes`           |                                                                           | paired Matter devices                                                                                                       |
| GET    | `/api/matter/discover`        |                                                                           | commissionable devices advertised over local-network mDNS                                                                   |
| POST   | `/api/matter/register`        | `{"code","instanceName"}`                                                 | Pair the selected network advertisement and persist its Matter node.                                                        |
| POST   | `/api/matter/commission`      | `{"code","networkOnly"}`                                                  | pair a device                                                                                                               |
| POST   | `/api/matter/wifi`            | `{"ssid","password"}`                                                     | Wi-Fi credentials for pairing                                                                                               |
| POST   | `/api/matter/thread`          | `{"dataset"}`                                                             | Thread dataset for pairing                                                                                                  |
| DELETE | `/api/matter/nodes/{nodeId}`  |                                                                           | unpair                                                                                                                      |

`/healthz` answers `{"ok", "matterConnected"}`; `matterConnected` is true once
the Matter controller has started and loaded the paired devices. While it
isn't, the `/api/matter` routes answer 503.

All command fields are optional. `brightness` is 1-100. `colorTemperaturePct`
runs from the device's warmest white (0) to its coolest (100). `color` is
`"#rrggbb"`. A client sends a rising `revision` with each command, so a slow
sync can't undo a newer command.

## Test

```bash
python3 scripts/verify.py
```

Installs the pinned dependencies, then runs Prettier, the TypeScript compiler
(strict), ESLint (typescript-eslint's strict type-checked rules), the Node
tests and the Python tests. The Node tests include a run of the real Matter
controller on a fresh fabric; the Python tests build the real hub and drive it
against a fake Govee API. `npm test` runs just the Node tests.

`node dist/main.js --no-matter` runs the hub without the Matter controller,
for Govee-only homes and tests.

## Wi-Fi device health

The hub includes a device inventory, SQLite health history, and a management page at `/manage`.
Add device opens a network discovery window for Matter devices advertising for
pairing or sharing. It scans while open, lists device names, addresses and
pairing availability, and stops when closed. Scan again retries discovery.
Pair and register on a discovered device asks for its setup code and pairs over
the network. The controller stores paired nodes in its Matter fabric; they
appear in the device inventory with connection status and device details.
Matter details include a name editor, last-seen time and reported uptime.
Names are stored in the hub's Matter data and used by configured Matter lights.
Last seen records successful device contact. Diagnostic reads run every 30
seconds; devices that omit uptime show Unavailable.
The inventory includes Type, Capabilities and Group columns. Type shows the
assigned category when present, otherwise the reported type. Matter details
show reported and assigned types separately. Functional capabilities come from
reported descriptors and attributes. Groups show room membership, including
organization membership for reporting-only devices.
Matter light details include a Group selector. Save group moves configured
endpoints to the selected room or No group and persists the room membership.
Create device credential in that window opens Pico health enrollment.
Pico W, Pico 2 W, and RP2040 boards with an ESP8285 UART radio report over verified HTTPS using individual credentials.
Their first authenticated report registers them; missed reports mark them offline.
See [Health monitoring](docs/health-monitoring.md) for setup, USB provisioning, API details, and tests.
For imaging and checking a board from scratch, use [Pico imaging bench](../pico-imaging-bench/README.md).

Device connection status uses each source: Govee cloud online flags, Matter
controller availability, and Pico health reports. Govee checks read state and
send no light commands. Results show their check time and are cached for
`health.goveeStatusCacheSeconds`; failed checks remain unknown rather than
claiming a light is offline. Govee health details do not offer Pico credentials
or report intervals.

### Manual Pico fan control

In **Pico Debug**, select a Pico. In the **PWM** row, release the slider to send the new duty, or type a whole percentage and press Enter or **Set**. The panel shows the reported duty alongside the target, report age, GPIO, frequency, polarity and report sequence. The chart shows one step per accepted report, oldest first. Its minimum, average and maximum cover the displayed readings. Confirmation means the Pico read back that duty from its PWM peripheral.

**PWM fan control** includes tachometer feedback for standard four-wire PC fans. Connect the tach lead as shown in the [wiring guide](../jomaa-images/README.md#sensor-and-fan-pins). No calibration is needed. **Tach** shows the average RPM, pulse count, input GPIO, measurement interval and pulses per revolution. **No pulses** can mean a stopped fan or a disconnected signal. **No reading** means the report has no tach measurement.

The control becomes editable after an image with **PWM fan control** reports from the current boot. If reports expire, the panel shows the saved setting and disables changes until reporting resumes. The hub keeps the setting across reboots. The chart starts over on each Pico boot. The hub keeps up to `health.historyLimit` readings in memory and retains the last report across hub restarts. Some fans continue spinning at zero duty. See [Fan control](../jomaa-images/README.md#fan-control) for the hardware settings and API.

The simulator runs the firmware’s PWM output and tachometer code. It models a direct wire from the Pico GPIO to the fan’s PWM input. The speed estimate scales with the duty measured at that wire and the supplied fraction of the fan’s rated voltage. Tach pulses follow that speed. **Pico PWM polarity** sets how the simulated firmware produces the signal. A simulation of a physical Pico starts from the polarity in that device’s fan report when available.

## Cameras

`/cameras` displays the camera slots configured by `cameraConfigFile`. MediaMTX provides the HLS streams and Video.js supplies the players. Each inventory and media request requires the Cameras capability on the account’s assigned node. See [camera configuration](../jomaa-cameras/config.md) for camera source credentials, codec requirements and service settings.

Frigate supplies motion and object activity, snapshots, and retained recording
clips. The same Cameras grant protects history and media, including byte-range
playback through another node. `cameraMonitoringConfigFile` supplies the private
provider origin and request limits. See [monitoring setup](../jomaa-frigate/README.md)
for the configured container runtime, retention, detection backends, and camera
overrides. The page filters activity by camera and type, pages through older
activity, and finds retained footage by local start time.
