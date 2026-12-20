# jomaa-images

[Hardware and image pin diagrams](#pin-diagrams) · [Commands](#commands) · [Fan control](#fan-control)

The Devices page's **Imaging** tab shows USB Picos attached to the Linux hub server. Selecting a runtime board reads its installed image and preselects its functions. Saved Wi-Fi settings are selected automatically; clear **Use saved Wi-Fi settings** to enter a different network or radio. The saved password stays on the host and Pico. Reading installed settings briefly interrupts the selected board and restarts it afterward. BOOTSEL boards use the default functions in `config.json` because their files cannot be read until MicroPython runs.

Health check requires Wi-Fi; I²C raw logging and PWM fan control require both. Temperature reading uses the Pico's internal sensor and emits Celsius over USB. I²C logging performs active reads on the configured buses.

`Flash image` confirms the target and filesystem erasure, then starts a server-owned run. The panel shows progress and each selected function's observed evidence. Closing the panel does not cancel imaging. The version history lists dashboard runs for the selected Pico, including failed attempts, up to `historyLimit`. Run summaries are private, and interrupted runs fail on hub restart. Prepared files remain in the private run directory.

The host needs Python, internet access for verified USB tools and firmware, readable/writable serial devices, and permission to mount the selected BOOTSEL volume with `udisksctl`. Imaging is noninteractive and does not run sudo. Health images need the hub service's `HUB_PASSWORD` environment and a trusted root CA through `trustedCaFile` or OS-verified chain extraction. The administrator password is never installed on the Pico. Wi-Fi credentials arrive over stdin and exist only in private prepared/device configuration.

Only the selected board is opened. A runtime board's returning unique ID is checked before formatting; a BOOTSEL board without a known runtime ID is identified by its USB bootloader identity before writing and checked after firmware returns. Multiple BOOTSEL targets are refused. Flashing validates the trusted UF2 digest, block layout, chip family and BOOTSEL volume, then formats LittleFS with the required flash alignment.

## Commands

The operator applies USB access on jerry from the current release with the root setup command. Push first, so the current release has the script:

```
ssh jerry python3 .local/share/jomaa-deploy/current/jomaa-images/setup_server.py
ssh -t jerry sudo python3 .local/share/jomaa-deploy/current/jomaa-images/setup_server.py --execute
```

The first command shows the policies. Execution grants the configured group access to matching Pico serial/block devices and permits noninteractive mounting only for the configured BOOTSEL USB identity and filesystem label. It reloads udev and updates matching attached device permissions. This root step is run by the user; ordinary deployment and imaging do not run sudo.

Run from the repository root:

```
python3 jomaa-images/images.py catalog
python3 jomaa-images/images.py discover
python3 jomaa-images/images.py state --target TARGET_ID
python3 jomaa-images/images.py prepare --output NEW_PRIVATE_DIRECTORY
python3 jomaa-images/images.py flash --target TARGET_ID
```

Preparation and flashing read one JSON request from stdin, such as `{"features":["temperature"],"wifi":{"ssid":"network","password":"","transport":"native"}}`. Every image includes health, Wi-Fi and OTA; requests specify additional application functions. Set `wifi` to an object with `ssid`, `password` and `transport` (`esp8285` or `native`); pass credentials through private input, never command-line arguments. Flashing accepts a null `password` to reuse the selected runtime Pico's saved password, with a matching network and transport; an empty string explicitly selects an open network. Saved settings are read and validated before firmware writing or filesystem erasure. `--config FILE` chooses host settings. Preparation opens no USB devices and requires explicit credentials. Flashing performs erasure; it emits structured stage, check and final-result events. Discovery, catalog and state emit one JSON object; state excludes passwords and device tokens.

## Pin diagrams

Hold the board with the components facing you and USB at the top. The numbers beside the holes are physical pin positions. Use the GP labels in software.

### Sensor and fan pins

The **Pico W-2023 with ESP8285**, **Pico W** and **Pico 2 W** use the same header positions for I²C. Select **I²C raw logging** and connect the sensor's SDA (data) and SCL (clock) to the same bus. Use a common ground and pull the bus lines up to 3.3 V.

<!-- pico-pins -->

| Bus | SDA · data | SCL · clock |
| --- | --- | --- |
| I²C0 | **GP4** (pin 6) | **GP5** (pin 7) |
| I²C1 | **GP6** (pin 9) | **GP7** (pin 10) |

Four-wire fan · PWM output to driver on **GP15** (pin 20), tach input on **GP14** (pin 19).

<!-- /pico-pins -->

Both direct-read and register-based I²C devices can use either bus. Devices sharing one bus need distinct addresses. Put two devices with the same fixed address on separate buses. The [stream settings](../jomaa-home-hub/devices/pico-health/stream.md) define the pins and any register reads for each bus.

The onboard temperature sensor, Wi-Fi radio and four-wire fan use no SDA or SCL pins. The W-2023 reserves its UART pins for the ESP8285. For Pico 2 W, use [matching RP2350 firmware](../pico-imaging-bench/README.md) with the bench tools.

### Hardware wiring

The [hardware schematic (PDF)](diagrams/hardware.pdf) shows the RP2040 Pico W-2023 header and its connection to the ESP8285. Leave the two Wi-Fi pins open even when Wi-Fi is idle. Each other GPIO row lists functions you can choose in software.

[![Pico W-2023 hardware pinout with fixed Wi-Fi wiring and alternate functions beside each pin](diagrams/hardware.png)](diagrams/hardware.pdf)

### Image assignments

Download the [interactive image pinout](diagrams/images.html) using **Download raw file** on GitHub. Open it in a browser and select your board and feature combination. The file works offline.

The [printable example (PDF)](diagrams/all-features.pdf) shows the W-2023 with MCP9808, fan control and OTA enabled. For a particular build, open `pinout.html` in its prepared directory. Preparation and flashing generate that sheet on the host. It stays off the Pico and contains no network credentials.

[![W-2023 image with Wi-Fi, MCP9808, fan control and OTA enabled, showing each assigned and unused pin](diagrams/all-features.png)](diagrams/all-features.pdf)

### Generating the diagrams

These commands print self-contained HTML without opening USB or requesting credentials. Redirect stdout to a new HTML file and open it in a browser.

| Command | Diagram |
| --- | --- |
| `python3 jomaa-images/images.py hardware` | Fixed Pico W-2023 wiring and alternate RP2040 pin functions, independent of image settings. |
| `python3 jomaa-images/images.py pinout` | Interactive preview of feature combinations and radio types. Select the board and features to see which pins the image uses. |

The preview and prepared sheet use the same renderer. The feature catalog supplies names and dependencies, `fan.gpio` and `fan.tachGpio` supply the PWM output and optional tachometer input and the [stream settings](../jomaa-home-hub/devices/pico-health/stream.md) supply `buses` and `espUart`. The preview includes health, Wi-Fi and OTA in every image. The ESP8285 wiring stays reserved even when the radio is idle. The preview marks overlapping assignments and differences between configured radio pins and board wiring.

Run `python3 jomaa-images/diagrams.py` from the repository root to refresh the README pin tables, images, PDFs and interactive file together. Rendering requires Google Chrome and the Python `playwright` package. The imaging tests check the published files against the current settings and templates using only the Python standard library.

## Fan control

Select **PWM fan control** to install a hardware PWM output controlled through the Pi hub's API. Wi-Fi and health are selected as prerequisites. The installed settings come from `fan` in [config.json](config.json), documented in [config.md](config.md). The output starts at `fan.startupPercent` before Wi-Fi or TLS setup and holds its last applied duty during network failures. Hardware PWM continues during uploads and retries. Reboot applies the startup duty, then retrieves the persisted hub setting.

The electrical profile is for a separately powered four-wire fan with a PWM control input. Connect `fan.gpio` to a suitable transistor or open-drain driver and share ground with the fan supply. `fan.inverted` describes that driver's polarity. The Pico GPIO must not power the fan or receive its supply voltage. Confirm the fan's PWM frequency, stop behavior and driver wiring before flashing.

Connect the fan's tach lead to the [tach input](#sensor-and-fan-pins). The standard four-wire PC fan profile reports RPM automatically. The Pico enables its internal pull-up. Check that the signal is compatible with 3.3 V before connecting it. Use level shifting for higher voltages. Only fans with a different documented pulse count need a `fan.pulsesPerRevolution` override.

The Pico counts falling edges by interrupt, including during uploads. Each new fan report samples the counter and elapsed time together. A retry sends the same observation while pulses accumulate for the next window. USB status reads leave the counter intact.

The API uses the Matter Fan Control cluster's attribute names and enum values. It supports Off, Low, Medium and High modes, with `fan.lowPercent` and `fan.mediumPercent` defining their ranges. The transport is the existing authenticated HTTPS device channel. This image does not advertise or commission as a Matter endpoint.

| Method | API | Body / response |
| --- | --- | --- |
| GET | `/api/devices/{id}/fan` | Returns `fan`, including `fanMode`, `fanModeSequence`, `percentSetting`, `percentCurrent`, `rpm`, `revision`, `appliedRevision`, `pending`, `available` and peripheral readback in `report`. |
| PUT | `/api/devices/{id}/fan` | Write exactly one attribute: `{"percentSetting":50}` or `{"fanMode":0}`. Returns 202 with the requested state; poll GET until `pending` is false. |
| POST | `/api/devices/{id}/fan/report` | Device-only report and command exchange using the individual device bearer token over verified HTTPS. |

GET and PUT require an owner session or the Devices scope. Fan modes follow Matter: Off is 0, Low is 1, Medium is 2, High is 3. A percent setting of 0 requests off and 100 requests maximum output. Null `percentSetting` leaves the setting unchanged. Unsupported attributes and modes are rejected. Repeating the same setting retains its revision. A new setting remains pending until a report acknowledges its revision. The reporter exchanges fan state at `fan.pollMilliseconds`; network operations can delay delivery.

`percentCurrent` reports the PWM peripheral's logical duty. With a valid sample, `report.tach` provides `gpio`, `pulses`, `elapsedMilliseconds` and `pulsesPerRevolution`. The hub divides the pulse count by the pulses per revolution and the measured time in minutes, then rounds to whole `rpm`. An interval without pulses yields zero and can indicate a disconnected wire. A missing sample yields null. Both `rpm` and `percentCurrent` become null when reports are older than `fan.staleMilliseconds` or health is offline. `report` retains the last observation and its identity. A fan that keeps spinning at zero PWM cannot be physically turned off through its PWM input alone. Firmware readback does not establish an electrical waveform or fan rotation.

## Verification

The installed startup emits its unique install ID, runtime UID, boot ID and selected features. The host reads these without entering raw REPL. Health passes after the configured count of new persisted reports from this boot, Wi-Fi after an observed valid IP, temperature after a finite Celsius sample, and I²C after a new persisted capture without capture errors. Fan control requires PWM peripheral readback from this installation that matches a fresh hub report acknowledging the requested revision. With tach enabled, the hub must also receive a sample from the configured input with the expected pulse count per revolution. A sample with zero pulses passes this check and does not confirm rotation. Empty captures are described as having no responding devices. Overall success requires all selected checks and installed startup execution after reset.

```
python3 -m unittest discover -s jomaa-images/tests -v
```

Tests use synthetic USB inventories, streams and hub records. They do not flash physical hardware. The images deployment module preserves private state, and the hub declares the component and bench as deployment inputs. Settings are described in [config.md](config.md).

## Over-the-air application imaging

Every new image includes the root bootstrap, OTA agent, health and Wi-Fi automatically. Re-image an existing Pico over USB once to install them; no OTA checkbox is needed. From **Devices →
Imaging → Configure Pico connections**, choose a Wi-Fi Pico and select the functions
in **Update application firmware over Wi-Fi**. Health, Wi-Fi and OTA remain enabled
so the board can receive its image and report startup. MicroPython/UF2 and the root
bootstrap are installed over USB/BOOTSEL.

The hub builds managed application files from the repository. The Pico downloads
them over its credential-authenticated HTTPS connection into a separate slot,
checks each SHA-256 digest and stages the image. Its root bootstrap verifies the
slot and starts the application. The hub verifies a new boot, the requested
functions and configured peripheral readback, then authorizes confirmation. A
second device report confirms that activation was committed before the run is
marked verified. A rejected download keeps the old image; an unconfirmed boot
restores the previous slot. Credentials, the trusted CA, the bootstrap and user
files stay in the root directory. OTA slots are reserved for managed image files.

Pin functions newly added by OTA start **Not configured**. Select their pins and
enable their connection after imaging. Configuration reports include PWM
frequency/duty readback and the initialized I²C bus. USB configuration waits for
a matching startup observation after reset. These observations establish firmware
peripheral initialization; they do not measure an electrical waveform or prove
that an external fan/sensor is physically connected.

The limits in `ota` are described in [config.md](config.md). The bootstrap's boot
confirmation deadline is installed during USB imaging.

Pending boots record their startup stage and last error. A rollback reports these details to the dashboard. The bootstrap clears temporary checksum buffers before loading the application.

## Independent modules

The imaging flow installs the module runtime and USB bootstrap automatically. Wi-Fi runs on the main core; health, I²C capture, PWM, MCP9808, internal temperature and application OTA run in separately supervised asynchronous tasks on the other core. Modules have private configuration snapshots, resource namespaces, retry state and owned subtasks. They share the MicroPython heap and cooperative peripheral scheduler.

The Pico configuration page exposes individual install, start, stop, restart, configure, update and remove actions. Module-package updates preserve the target's configuration and stopped state, and keep peer tasks running. Changing pin connections restarts only the affected hardware tasks. USB REPL configuration pauses and resumes the Wi-Fi worker while peripheral tasks remain active. Stopping Wi-Fi prevents further network commands and requires USB recovery. The OTA task controls full-application imaging; kernel package management remains available when that task is stopped.

Full application or MicroPython imaging restarts the Pico. An existing Pico needs a USB image to install the modular bootstrap before using module management. Each future image includes it.
