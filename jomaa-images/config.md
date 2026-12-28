# Imaging settings

`config.json` configures the USB imaging component and the hub's imaging adapter. Its documentation check covers every setting.

| Setting | Meaning |
| --- | --- |
| `header` | Physical Pico pins in order down the left edge and up the right. Numbers identify GPIOs and strings name fixed pins. The imaging tools and browser use the same pin order. |
| `command` | Interpreter and component entrypoint, run from the release root without a shell. |
| `benchScripts` | Existing Pico tool directory relative to the release root. |
| `hubDeploy` | Existing hub deployment declaration; its first route supplies the HTTPS hostname. |
| `runDirectory` | Private prepared image directories relative to the release root. |
| `runStateFile` | Private persisted run summaries relative to the release root. |
| `lockFile` | Private host lock shared by command-line and browser imaging runs. |
| `trustedCaFile` | Trusted root CA file, PEM or DER; null selects the OS-verified hub chain and requires Python with `get_verified_chain`. |
| `commandTimeoutSeconds` | Discovery, catalog and host command deadline. |
| `inspectionAttempts` | Maximum USB inspection attempts when the console gives no complete settings reply. |
| `inspectionTimeoutSeconds` | Deadline for reading the selected Pico's installed settings, including USB tool preparation and restart. |
| `flashTimeoutSeconds` | Whole imaging subprocess deadline. |
| `verificationSeconds` | Deadline for USB startup confirmation from the installed image. |
| `usbTimeoutSeconds` | Deadline for a USB console operation. |
| `returnTimeoutSeconds` | Deadline for a board changing USB mode. |
| `pollMilliseconds` | Browser status polling, USB observation reads, and the delay between USB inspection attempts. |
| `signalActivityMilliseconds` | How long the debug wiring diagram shows a pulse after confirmed pin activity. |
| `historyLimit` | Maximum number of recent imaging runs retained per Pico, with no age limit. |
| `maxOutputBytes` | Maximum command output and incomplete USB observation buffer size. |
| `maxRequestBytes` | Maximum encoded image request accepted by the hub and command. |
| `healthIntervalSeconds` | Heartbeat interval configured when installing the health reporter. |
| `defaultWifiTransport` | Initially selected physical radio transport in the imaging panel. |
| `setup` | One-time root-owned USB access policies applied only by the operator. |
| `setup.group` | Existing group granted Pico serial access and BOOTSEL mount permission. |
| `setup.udevRulesFile` | Absolute destination for the root-owned Pico device rules. |
| `setup.polkitRulesFile` | Absolute destination for the root-owned BOOTSEL mount policy. |
| `setup.udevadm` | Absolute udev command used for rule reload, device identity lookup and targeted change events. |
| `discovery` | Linux USB discovery settings. |
| `discovery.ttyDirectory` | Kernel tty device inventory. |
| `discovery.blockDirectory` | Kernel block device inventory. |
| `discovery.deviceDirectory` | Host device nodes. |
| `discovery.serialDirectory` | Stable serial device links. |
| `discovery.vendorId` | USB vendor to include. |
| `discovery.runtimeProductId` | MicroPython runtime USB product. |
| `discovery.bootselProductId` | RP2040 BOOTSEL USB product. |
| `discovery.bootselLabel` | BOOTSEL filesystem label required for discovery and mount authorization. |
| `discovery.blockCommand` | Command returning block paths, labels and mountpoints as lsblk JSON. |
| `discovery.mountCommand` | Noninteractive mount command, followed by the selected block device path. |
| `vsys` | Pico system power input range. |
| `vsys.minVolts` | Minimum VSYS input voltage. |
| `vsys.maxVolts` | Maximum VSYS input voltage. |
| `simulation` | Isolated virtual hardware for the dashboard. |
| `simulation.command` | Fixed interpreter and simulator script, relative to the release. |
| `simulation.maxConcurrent` | Maximum simultaneous simulation jobs on a hub. |
| `simulation.maxFans` | Maximum simulated fan channels in a request. |
| `simulation.maxEncoderSteps` | Maximum rotation steps in either direction and maximum shaft clicks per simulation run. |
| `simulation.oled` | Virtual monochrome I²C display. |
| `simulation.oled.model` | Board marking shown by the display controls. |
| `simulation.oled.width` | Display width in pixels. |
| `simulation.oled.height` | Display height in pixels. |
| `simulation.oled.addresses` | Selectable seven-bit I²C addresses in hexadecimal. |
| `simulation.minCelsius` | Lower MCP9808 input bound. |
| `simulation.maxCelsius` | Upper MCP9808 input bound. |
| `simulation.idleCelsius` | Temperature at which the simulated hub requests zero duty. |
| `simulation.fullCelsius` | Temperature at which the simulated hub requests full duty. |
| `simulation.maxRpm` | Ideal fan speed at full duty and rated voltage. |
| `simulation.exampleFanVolts` | Fan rating and supply output in the simulator’s example boards. |
| `simulation.inputDelayMilliseconds` | Delay for collecting slider edits before running firmware. |
| `debug` | Live GPIO diagnostics, active while the dashboard requests samples. |
| `debug.sampleMilliseconds` | Target interval between Pico samples. |
| `debug.reportMilliseconds` | Interval between buffered uploads and dashboard reads during a capture. |
| `debug.bufferSamples` | Maximum samples held for a batch. New samples displace the oldest while the link is busy. |
| `debug.windowSamples` | Maximum samples kept in hub memory and shown on the dashboard. |
| `debug.leaseMilliseconds` | Time before the hub and board independently stop a capture without renewal. |
| `telemetry` | Installed USB observations and internal temperature sensor calibration. |
| `telemetry.sampleMilliseconds` | Minimum interval between USB observations and temperature samples, and the Wi-Fi-only connection check interval. |
| `telemetry.idleMilliseconds` | Main loop delay for an image without health reporting. |
| `telemetry.baud` | Host USB serial observation baud rate. |
| `telemetry.temperatureAdc` | ADC channel of the internal temperature sensor. |
| `telemetry.referenceVolts` | ADC supply voltage used to convert the unsigned sample. |
| `telemetry.referenceCelsius` | Calibration reference temperature. |
| `telemetry.referenceSensorVolts` | Sensor output voltage at the reference temperature. |
| `telemetry.voltsPerCelsius` | Sensor voltage change per Celsius degree. |
| `sensor` | Default MCP9808 wiring; SDA and SCL come from the selected bus in the Pico stream settings. |
| `sensor.bus` | Hardware I²C bus initially selected in the device configuration page. |
| `sensor.address` | Default seven-bit MCP9808 address, from 0x18 through 0x1f. |
| `encoder` | Default rotary encoder signal GPIOs for a prepared image. |
| `encoder.clk` | Header GPIO for the CLK input with an internal pull-up. |
| `encoder.dt` | Separate header GPIO for the DT input with an internal pull-up. |
| `button` | Momentary-button GPIO, action and debounce settings. |
| `button.gpio` | Initial GPIO input with an internal 3.3 V pull-up. |
| `button.target` | Preferred output for a new button. Fan PWM and WS2815 strips can be selected in Pico Debug when enabled. |
| `button.debounceMilliseconds` | Time a GPIO level must stay stable after an edge before the button accepts the press or release. |
| `features[].requiresAny` | Optional set of alternative features that can satisfy a feature dependency. |
| `strip` | WS2815 image defaults, simulator supply voltage and firmware timing. |
| `strip.gpio` | Default Pico output for the strip's DIN connection. |
| `strip.pixels` | Initial number of RGB pixels. |
| `strip.maxPixels` | Largest pixel count accepted by Pico Debug and imaging. |
| `strip.color` | Initial uniform RGB color in lowercase `#rrggbb` format. |
| `strip.supplyVolts` | Strip supply voltage required in the simulator. |
| `strip.bitTimingNanoseconds` | High and low durations for a zero bit followed by high and low durations for a one bit. |
| `strip.resetMicroseconds` | Low interval before and after a data frame, allowing the strip to latch the color. |
| `fan` | Hardware PWM output and Matter Fan Control attribute mapping. |
| `fan.gpio` | Pico GPIO connected to the fan's PWM driver input; must not overlap the selected radio or I²C pins. |
| `fan.tachGpio` | Tachometer input enabled with PWM fan control. The Pico pulls this pin up to 3.3 V. It must be separate from PWM, radio and I²C. Set both tach settings to null for an image with PWM alone. |
| `fan.pulsesPerRevolution` | Falling edges per rotation. The default follows the four-wire PC fan specification. Override only for a fan with a different documented pulse count. |
| `fan.frequencyHz` | Requested hardware PWM frequency. The runtime reports the frequency read back from the PWM peripheral. |
| `fan.inverted` | Invert GPIO duty for an inverting transistor or open-drain driver, so logical fan duty remains proportional to the requested percent. |
| `fan.startupPercent` | PWM percent applied at boot until an authenticated hub command arrives. |
| `fan.lowPercent` | Low mode duty and upper boundary of the Low percent range. |
| `fan.mediumPercent` | Medium mode duty and upper boundary of the Medium percent range; exceeds `fan.lowPercent` and is below maximum duty. |
| `fan.pollMilliseconds` | Minimum interval between fan state exchanges on the reporter's shared verified HTTPS connection. Network operations and retries can extend the interval. |
| `fan.staleMilliseconds` | Age after which reported PWM duty and tachometer speed are unavailable in the API; must exceed `fan.pollMilliseconds`. |
| `features` | Ordered supported image options. |
| `features[].id` | Function ID used in requests and image manifests. |
| `features[].label` | Checkbox label. |
| `features[].description` | Function description shown beside the checkbox. |
| `features[].requires` | Prerequisite function IDs. |
| `features[].default` | Initial checkbox state when installed settings are unavailable, such as in BOOTSEL mode. |

Firmware source and trusted digest are read from the existing bench tool's firmware settings. I²C pins, sampling and transport limits are read from the existing Pico stream settings; the receiver's byte limit is read from the hub settings. A runtime image uses the selected physical radio; a Pico W firmware label does not identify an external radio.
