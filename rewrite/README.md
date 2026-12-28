# Home hub and UI

This directory contains a parallel implementation. The repository root still runs the reference application. The two versions have separate source trees, dependency locks and builds.

![How the browser, access checks and services handle a request](architecture.svg)

## Build a separate copy

Run these commands from the root of a Git checkout. Choose an unused destination outside the checkout. Use the [hub prerequisites](../jomaa-home-hub/README.md) for Node, Python and Chrome.

```sh
python3 rewrite/assemble.py ../jomaa-candidate
cd ../jomaa-candidate
python3 jomaa-deploy/verify.py hub
```

The hub check installs its locked dependencies, builds the browser and server, and runs formatting, type, lint, Node, Python and browser checks. Run `python3 jomaa-deploy/verify.py` in the assembled directory for all components. The Frigate check uses Docker.

The assembler reads tracked paths and uses the working copy of each file. It refuses an existing destination and fails if a production hub module, public asset, Lights client or health Worker source lacks a replacement. It takes shared inputs such as deployment declarations, artwork, settings, reference tests and review rules from the checkout. Local credentials, databases, installed packages and build outputs stay out of the copy. Each component keeps its normal directory name in the assembled tree.

## Who controls each operation

| Operation | Owner | Rule |
| --- | --- | --- |
| Change a selection or sign out | [RequestScope](jomaa-home-hub/web/request-scope.js) | Each caller owns an operation handle. A replacement retires its predecessor before abort listeners run. |
| Open a page | [PageAccess](jomaa-home-hub/src/browser-assets/catalog.ts) | Account destinations and prefetch use one declaration of the page's scopes. The API checks each request separately. |
| Call the hub | [Router](jomaa-home-hub/src/http/router.ts) and [Dispatch](jomaa-home-hub/src/access/policy.ts) | A match carries the handler, required access and response limit. Handlers receive a request context with cancellation and current access. |
| Select a home | [Principal](jomaa-home-hub/src/access/principal.ts) and [Federation](jomaa-home-hub/src/federation.ts) | A delegated request can exercise only its signed permission. The gateway checks the current grant while forwarding live device captures. |
| Create an account | [Accounts](jomaa-home-hub/src/accounts.ts) | Redeeming an invitation, assigning grants and claiming a shared board run in one database transaction. |
| Edit devices and rooms | [DeviceCatalog](jomaa-home-hub/src/layout/catalog.ts) and [LayoutChanges](jomaa-home-hub/src/layout/changes.ts) | Both inventory views use the same device identities. Management and Matter writes share a queue. The hub publishes the new layout after the file write succeeds. |
| Control lights | [TargetGraph](jomaa-home-hub/src/lights/targets.ts) and [Synchronizer](jomaa-home-hub/src/lights/synchronizer.ts) | Replacing a layout preserves the command revision for each client. |
| Work on a board | [BoardSession](jomaa-home-hub/web/ui/board/session.js) and [BoardGateway](jomaa-home-hub/web/ui/board/gateway.js) | The session holds the drawing. The gateway separates USB operations, Wi-Fi configuration and simulation. |
| Stop the hub | [Lifetime](jomaa-home-hub/src/startup/lifetime.ts) | Startup registers resources as it acquires them. Shutdown and failed startup release them in reverse order. |

## Where to extend the implementation

- Add an endpoint to its [feature](jomaa-home-hub/src/features) and register it with the [API](jomaa-home-hub/src/api.ts). Decode untrusted fields in the handler and pass the operation to its owner.
- Define management wire values and device keys in the [shared protocol](jomaa-home-hub/src/layout/protocol.ts). The browser bundles the same definitions the hub imports. Keep display text out of dispatch decisions.
- Add page behavior in the [page modules](jomaa-home-hub/web/ui). The [asset catalog](jomaa-home-hub/src/browser-assets/catalog.ts) supplies entry points to the browser build and the server. The server follows their dependencies to generate versioned prefetch URLs.
- Configure [runtime limits](jomaa-home-hub/config/runtime.md), [device settings](jomaa-home-hub/config/domain.md) and [client settings](jomaa-home-hub/config/client.md) in their respective files. Use the component's existing declaration for values it already owns.

## Compare two builds

Build the reference hub and the assembled hub with `npm ci` and `npm run build` in their respective `jomaa-home-hub` directories. From the assembled hub, run the command below with the path to the reference hub and a new output directory.

```sh
npm run test:parity -- --baseline "$REFERENCE_HUB" --output "$EVIDENCE"
```

Both builds run the reference Playwright suite. The comparison also checks screenshots, opens temporary stores in both directions and switches versions during a signed-in session and an offline wiring edit. Use `--baseline-only` or `--candidate-only` to run one side for diagnosis. The selector is available only in tests.
