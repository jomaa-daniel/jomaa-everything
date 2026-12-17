# Hub browser tests

`npm run test:browser` builds the UI and runs Chrome against local fixtures. Existing integration suites exercise
the actual hub API with substitute devices and storage. Mock-browser suites run the shipped HTML, CSS, and
JavaScript with replaceable HTTP modules.

## Configure a scenario

Each `MockModule` owns its routes. A route receives the method, URL, headers, and decoded body, and returns an HTTP
status, JSON or text, and response headers. A test supplies modules at startup and can add an override for one
route while the page is open. Route matching uses the URL path, so a response can examine query parameters separately.

```ts
const session = await MockBrowser.open({
  path: "/lights",
  modules: [
    mockLights(),
    {
      name: "room unavailable",
      routes: [
        {
          method: "GET",
          path: "/api/targets/lounge/state",
          respond: () => ({ status: 503, json: { error: "Temporarily unavailable" } }),
        },
      ],
    },
  ],
});
```

Later modules take priority. Mock responses can use deferred promises to hold a request while the user changes
selection or signs out. Tests can assert which requests left the page through `session.network.requests`. Close
the session after each test. Unmatched API calls, requests to other origins, and browser exceptions fail the test.

## Controls and coverage

| Surface                    | Browser scenarios                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home and shared navigation | Page links, access-aware prefetch, site identity, host details, keyboard navigation, desktop and mobile navigation.                                                                                     |
| Lights                     | Sign-in and retry, home and room selection, power, brightness, temperature, fixed and custom swatches, save and cancel color, status expansion, per-device command results.                             |
| Cameras                    | Sign-in and sign-out, Refresh and Reconnect, live controls, camera and activity filters, older and latest history, snapshots, generated live media, activity and manual recordings, playback and close. |
| Devices                    | Sign-in and sign-out, refresh, tabs, device selection and mobile Back, search and clear, filters, name editing, group assignment, type and group creation, rename, delete and cancel.                   |
| Device health and Matter   | Discovery and rescan, pair and register, Back and cancel, group changes, reporter enrollment, credentials, logs and older pages, live I²C viewing, pause and resume, report interval changes.           |
| Pico Imaging               | USB refresh, board selection, Retry and close, feature dependencies, stored or manual Wi-Fi, radio selection, flash, follow a run, verify results and version history.                                  |
| Accounts and Join          | Sign-in and sign-out, refresh, inspect, invite, clipboard, claim and retry, grants, routing, change invitation expiration, revoke, delete, account creation and cancellation paths.                     |
| Secrets                    | Sign-in and sign-out, reveal, hide, add, edit, removal, cancel, save, reauthentication, and redeploy progress and return.                                                                               |

## Live house smoke test

Run `JOMAA_LIVE_HUB=1 npm run test:browser:live` only after the fixture and visual checks. The hub origin comes from
the deployment declaration. Supply `JOMAA_HUB_PASSWORD` through a secure environment to load the candidate Lights,
Devices, and Cameras pages against the live hub's read APIs. The suite closes its test session on exit. Physical
commands, camera media, and USB imaging stay in the fixture suites. Live runs produce no screenshots or traces.
