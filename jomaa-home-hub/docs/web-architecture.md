# Web UI architecture

Devices, Pico Imaging, Cameras, and Lights each have a controller that owns feature state. The page binds browser
events to controller methods and projects state into the DOM. The composition modules supply production gateways,
timers, and renderers. Tests can supply those dependencies directly.

```mermaid
flowchart LR
    event[DOM events] --> page[Page composition]
    page --> controller[Feature controller]
    controller --> scope[RequestScope]
    controller --> port[Feature gateway]
    controller --> view[DOM projection]
    timer[Scheduler] --> controller
    port --> json[JSON client]
    json --> api[Hub API]
    view --> media[Video.js player adapter]
```

The JSON client returns parsed responses and throws errors with HTTP status. The feature decides how to handle
denials after checking request ownership. The Devices catalog, device health, and Lights gateways use the page's
selected hub. Cameras and USB Pico Imaging send requests to the current hub directly.

## Request lifetimes

```mermaid
sequenceDiagram
    participant V as Page
    participant C as Controller
    participant S as RequestScope
    participant G as Gateway
    V->>C: Refresh or select
    C->>S: Begin a keyed operation
    S-->>C: Signal and ownership check
    C->>G: Read with signal
    opt Replacement or session reset
        V->>C: Change context
        C->>S: Abort and retire affected operations
    end
    G-->>C: Data or error
    C->>S: Check ownership
    alt Current operation
        C-->>V: Publish state or handle failure
        C->>S: Finish
    else Retired operation
        C->>C: Discard the outcome
    end
```

- **Devices** keeps the access and catalog state in the controller. The catalog projects inventory, group
  membership, capabilities, and health into filters. A saved edit with a failed reload leaves editing locked until
  a refresh retrieves current values. Health history and live I²C follow the selected device.
- **Pico Imaging** tracks board inspection by selection and accepted flashes by signed-in host session. A flash
  can continue through selection changes and report a new USB identity after the board boots.
- **Cameras** tracks inventory and history independently. The controller owns selection, pagination, and polling.
  The view owns live and recorded player creation and disposal.
- **Lights** overlays pending device changes on the confirmed observation. The controller sends commands by device
  capability, settles each device separately, and waits for sent writes before reading the affected state.
