# jomaa-images

[Hardware and image pin diagrams](#pin-diagrams) · [Commands](#commands) · [Fan control](#fan-control)

The Devices page's **Imaging** tab shows USB Picos attached to the Linux hub server. Selecting a runtime board reads its installed image and preselects its functions. Saved Wi-Fi settings are selected automatically; clear **Use saved Wi-Fi settings** to enter a different network or radio. The saved password stays on the host and Pico. Reading installed settings briefly interrupts the selected board and restarts it afterward. BOOTSEL boards use the default functions in `config.json` because their files cannot be read until MicroPython runs.

Health check requires Wi-Fi; I²C raw logging and PWM fan control require both. Temperature reading uses the Pico's internal sensor and emits Celsius over USB. I²C logging performs active reads on the configured buses. It can run alongside MCP9808 monitoring and follows the monitor's SDA and SCL assignment on their shared I²C controller.

`Flash image` confirms the target and filesystem erasure, then starts a server-owned run. The panel shows installation progress and which selected functions started on the Pico. Closing the panel does not cancel imaging. The version history lists dashboard runs for the selected Pico, including failed attempts, up to `historyLimit`. Run summaries are private, and interrupted runs fail on hub restart. Prepared files remain in the private run directory.

**Pico Debug** refreshes USB and Wi-Fi status automatically. Open a Pico and choose **Simulate board** to run its wiring in the simulator. The board stays open when it disconnects. A Pico without readable wiring has its own simulator drawing.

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

Preparation and flashing read one JSON request from stdin, such as `{"features":["temperature"],"wifi":null}`. Wi-Fi images set `wifi` to an object with `ssid`, `password` and `transport` (`esp8285` or `native`); pass credentials through private input, never command-line arguments. Flashing accepts a null `password` to reuse the selected runtime Pico's saved password, with a matching network and transport; an empty string explicitly selects an open network. Saved settings are read and validated before firmware writing or filesystem erasure. `--config FILE` chooses host settings. Preparation opens no USB devices and requires explicit credentials. Flashing performs erasure; it emits structured stage, check and final-result events. Discovery, catalog and state emit one JSON object; state excludes passwords and device tokens.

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

The [printable example (PDF)](diagrams/all-features.pdf) shows the W-2023 with every feature enabled. For a particular build, open `pinout.html` in its prepared directory. Preparation and flashing generate that sheet on the host. It stays off the Pico and contains no network credentials.

[![W-2023 image with Wi-Fi, I²C sensors and fan control enabled, showing each assigned and unused pin](diagrams/all-features.png)](diagrams/all-features.pdf)

### Generating the diagrams

These commands print self-contained HTML without opening USB or requesting credentials. Redirect stdout to a new HTML file and open it in a browser.

| Command | Diagram |
| --- | --- |
| `python3 jomaa-images/images.py hardware` | Fixed Pico W-2023 wiring and alternate RP2040 pin functions, independent of image settings. |
| `python3 jomaa-images/images.py pinout` | Interactive preview of feature combinations and radio types. Select the board and features to see which pins the image uses. |

The preview and prepared sheet use the same renderer. The feature catalog supplies names and dependencies, `fan.gpio` and `fan.tachGpio` supply the PWM output and optional tachometer input and the [stream settings](../jomaa-home-hub/devices/pico-health/stream.md) supply `buses` and `espUart`. An image without Wi-Fi uses `defaultWifiTransport` to illustrate the board. The ESP8285 wiring stays reserved even when the radio is idle. The preview marks overlapping assignments and differences between configured radio pins and board wiring.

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

## Rotary encoder

Select **Rotary encoder** in Pico Imaging. The pinout sheet shows the CLK and DT GPIOs. Connect **+** to **3V3** and **GND** to Pico ground. The decoder enables pull-ups and counts a signed step for each complete quadrature cycle. Position starts at zero on boot and appears with the CLK and DT levels in the USB status stream.

In **Pico Debug**, select the physical Pico, add or move its encoder wires, then choose **Save connections**. The Pico restarts with the selected signal GPIOs. If you simulated the connected board first, stop the simulation to save those edits. **Health check** and **Wi-Fi** enable wireless saving and the **Start debug** live view. For a USB-only image, select the Pico's USB connection to save. Use the wiring drawing to place power and ground and to plan simulation-only parts.

For a five-pin encoder, connect **GND** to ground, **+** to 3V3 and **SW**, **DT** and **CLK** to separate GPIOs. SW is optional. Pressing the shaft pulls SW low. A debounced release counts one click. The encoder settings let you monitor clicks or toggle a fan or WS2815 strip. Rotation works with SW disconnected.

In the simulator, use the turn buttons and **Click SW**. The virtual knob sends transitions through the firmware decoder and button handler. The pin monitor shows the decoded position, input levels and switch clicks.

## WS2815 RGB strip

Select **WS2815 RGB strip** in Pico Imaging. Connect the GPIO shown on the pinout to the strip's **DIN** through a 3.3 V to 5 V logic level shifter. Use a separate supply at the voltage shown on the pinout, size it for the strip, and connect the supply, strip and Pico grounds. Follow the strip's wiring instructions for the backup data input.

In **Pico Debug**, select the Pico, wire the strip's DIN to an available GPIO, set the pixel count and choose a color. **Save connections** applies and persists these settings. With **Wi-Fi** and **Health check**, a color-only update takes effect without restarting. Use the USB connection to save on a USB-only image.

In the simulator, connect the strip to a supply using the voltage shown on the pinout, share ground with the Pico, and choose a color. The preview shows the color sent by the firmware, and the pin monitor lists the DIN output and pixel count. **Simulate board** offers WS2815 on images without the driver. Stopping that simulation clears the virtual strip's connections from the wiring board.

## Verification

After reset, the installed software reports its install ID, USB identity, boot ID and selected functions over USB. Imaging succeeds when that report matches the Pico and image. Use Pico Debug to check live sensor readings and peripherals, and Device health to check network reports.

```
python3 -m unittest discover -s jomaa-images/tests -v
```

Tests use synthetic USB inventories, streams and hub records. They do not flash physical hardware. The images deployment module preserves private state, and the hub declares the component and bench as deployment inputs. Settings are described in [config.md](config.md).

## Momentary button

Select **Momentary button** and an output feature during imaging. In Pico Debug, select the button GPIO and target, then save the connections. Wire the switch’s COM terminal to Pico GND and its normally open terminal to the selected GPIO. The Pico supplies the pull-up internally.

For a fan, a complete press and release sets PWM to 0%. The next click restores the saved duty. A hub change while paused sets the duty to use on resume. For a WS2815 strip, a click turns the strip off and the next restores its configured color. Both targets work with Wi-Fi disconnected, and a Pico restart clears the pause.
