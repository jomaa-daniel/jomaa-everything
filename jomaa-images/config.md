# Imaging settings

`config.json` configures the USB imaging component and the hub's imaging adapter. Its documentation check covers every setting.

| Setting                          | Meaning                                                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`                        | Interpreter and component entrypoint, run from the release root without a shell.                                                                                                             |
| `benchScripts`                   | Existing Pico tool directory relative to the release root.                                                                                                                                   |
| `hubDeploy`                      | Existing hub deployment declaration; its first route supplies the HTTPS hostname.                                                                                                            |
| `runDirectory`                   | Private prepared image directories relative to the release root.                                                                                                                             |
| `runStateFile`                   | Private persisted run summaries relative to the release root.                                                                                                                                |
| `lockFile`                       | Private host lock shared by command-line and browser imaging runs.                                                                                                                           |
| `trustedCaFile`                  | Trusted root CA file, PEM or DER; null selects the OS-verified hub chain and requires Python with `get_verified_chain`.                                                                      |
| `commandTimeoutSeconds`          | Discovery, catalog and host command deadline.                                                                                                                                                |
| `inspectionTimeoutSeconds`       | Deadline for reading the selected Pico's installed settings, including USB tool preparation and restart.                                                                                     |
| `flashTimeoutSeconds`            | Whole imaging subprocess deadline.                                                                                                                                                           |
| `verificationSeconds`            | Deadline for observations from the installed startup.                                                                                                                                        |
| `usbTimeoutSeconds`              | Deadline for a USB console operation.                                                                                                                                                        |
| `returnTimeoutSeconds`           | Deadline for a board changing USB mode.                                                                                                                                                      |
| `pollMilliseconds`               | Browser status polling, USB observation reads, and persisted report checks.                                                                                                                  |
| `historyLimit`                   | Maximum number of recent imaging runs retained per Pico, with no age limit.                                                                                                                  |
| `maxOutputBytes`                 | Maximum command output and incomplete USB observation buffer size.                                                                                                                           |
| `maxRequestBytes`                | Maximum encoded image request accepted by the hub and command.                                                                                                                               |
| `healthReports`                  | Required new persisted heartbeats from the installed boot.                                                                                                                                   |
| `healthIntervalSeconds`          | Reporter interval selected during imaging verification.                                                                                                                                      |
| `defaultWifiTransport`           | Initially selected physical radio transport in the imaging panel.                                                                                                                            |
| `setup`                          | One-time root-owned USB access policies applied only by the operator.                                                                                                                        |
| `setup.group`                    | Existing group granted Pico serial access and BOOTSEL mount permission.                                                                                                                      |
| `setup.udevRulesFile`            | Absolute destination for the root-owned Pico device rules.                                                                                                                                   |
| `setup.polkitRulesFile`          | Absolute destination for the root-owned BOOTSEL mount policy.                                                                                                                                |
| `setup.udevadm`                  | Absolute udev command used for rule reload, device identity lookup and targeted change events.                                                                                               |
| `discovery`                      | Linux USB discovery settings.                                                                                                                                                                |
| `discovery.ttyDirectory`         | Kernel tty device inventory.                                                                                                                                                                 |
| `discovery.blockDirectory`       | Kernel block device inventory.                                                                                                                                                               |
| `discovery.deviceDirectory`      | Host device nodes.                                                                                                                                                                           |
| `discovery.serialDirectory`      | Stable serial device links.                                                                                                                                                                  |
| `discovery.vendorId`             | USB vendor to include.                                                                                                                                                                       |
| `discovery.runtimeProductId`     | MicroPython runtime USB product.                                                                                                                                                             |
| `discovery.bootselProductId`     | RP2040 BOOTSEL USB product.                                                                                                                                                                  |
| `discovery.bootselLabel`         | BOOTSEL filesystem label required for discovery and mount authorization.                                                                                                                     |
| `discovery.blockCommand`         | Command returning block paths, labels and mountpoints as lsblk JSON.                                                                                                                         |
| `discovery.mountCommand`         | Noninteractive mount command, followed by the selected block device path.                                                                                                                    |
| `telemetry`                      | Installed USB observations and internal temperature sensor calibration.                                                                                                                      |
| `telemetry.sampleMilliseconds`   | Minimum interval between USB observations and temperature samples, and the Wi-Fi-only connection check interval.                                                                             |
| `telemetry.idleMilliseconds`     | Main loop delay for an image without health reporting.                                                                                                                                       |
| `telemetry.baud`                 | Host USB serial observation baud rate.                                                                                                                                                       |
| `telemetry.temperatureAdc`       | ADC channel of the internal temperature sensor.                                                                                                                                              |
| `telemetry.referenceVolts`       | ADC supply voltage used to convert the unsigned sample.                                                                                                                                      |
| `telemetry.referenceCelsius`     | Calibration reference temperature.                                                                                                                                                           |
| `telemetry.referenceSensorVolts` | Sensor output voltage at the reference temperature.                                                                                                                                          |
| `telemetry.voltsPerCelsius`      | Sensor voltage change per Celsius degree.                                                                                                                                                    |
| `sensor`                         | Default MCP9808 wiring; SDA and SCL come from the selected bus in the Pico stream settings.                                                                                                  |
| `sensor.bus`                     | Hardware I²C bus initially selected in the device configuration page.                                                                                                                        |
| `sensor.address`                 | Default seven-bit MCP9808 address, from 0x18 through 0x1f.                                                                                                                                   |
| `fan`                            | Hardware PWM output and Matter Fan Control attribute mapping.                                                                                                                                |
| `fan.gpio`                       | Pico GPIO connected to the fan's PWM driver input; must not overlap the selected radio or I²C pins.                                                                                          |
| `fan.tachGpio`                   | Tachometer input enabled with PWM fan control. The Pico pulls this pin up to 3.3 V. It must be separate from PWM, radio and I²C. Set both tach settings to null for an image with PWM alone. |
| `fan.pulsesPerRevolution`        | Falling edges per rotation. The default follows the four-wire PC fan specification. Override only for a fan with a different documented pulse count.                                         |
| `fan.frequencyHz`                | Requested hardware PWM frequency. The runtime reports the frequency read back from the PWM peripheral.                                                                                       |
| `fan.inverted`                   | Invert GPIO duty for an inverting transistor or open-drain driver, so logical fan duty remains proportional to the requested percent.                                                        |
| `fan.startupPercent`             | PWM percent applied at boot until an authenticated hub command arrives.                                                                                                                      |
| `fan.lowPercent`                 | Low mode duty and upper boundary of the Low percent range.                                                                                                                                   |
| `fan.mediumPercent`              | Medium mode duty and upper boundary of the Medium percent range; exceeds `fan.lowPercent` and is below maximum duty.                                                                         |
| `fan.pollMilliseconds`           | Minimum interval between fan state exchanges on the reporter's shared verified HTTPS connection. Network operations and retries can extend the interval.                                     |
| `fan.staleMilliseconds`          | Age after which reported PWM duty and tachometer speed are unavailable in the API; must exceed `fan.pollMilliseconds`.                                                                       |
| `features`                       | Ordered supported image options.                                                                                                                                                             |
| `features[].id`                  | Function ID used in requests and image manifests.                                                                                                                                            |
| `features[].label`               | Checkbox label.                                                                                                                                                                              |
| `features[].description`         | Function description shown beside the checkbox.                                                                                                                                              |
| `features[].requires`            | Prerequisite function IDs.                                                                                                                                                                   |
| `features[].default`             | Initial application checkbox state when installed settings are unavailable, such as in BOOTSEL mode. Health, Wi-Fi and OTA are always included and have no checkbox.                         |

Firmware source and trusted digest are read from the existing bench tool's firmware settings. I²C pins, sampling and transport limits are read from the existing Pico stream settings; the receiver's byte limit is read from the hub settings. A runtime image uses the selected physical radio; a Pico W firmware label does not identify an external radio.

## Over-the-air imaging

| Setting                            | Meaning                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `ota`                              | Application image download, activation and retention limits.                                                          |
| `ota.chunkBytes`                   | Maximum raw bytes sent in one authenticated image-file response. Hex encoding must fit the Pico HTTPS response limit. |
| `ota.maxFileBytes`                 | Maximum bytes in one managed application file.                                                                        |
| `ota.maxBundleBytes`               | Maximum total application image bytes.                                                                                |
| `ota.maxFiles`                     | Maximum managed files in one image manifest.                                                                          |
| `ota.downloadSeconds`              | Device download deadline before retaining the current image.                                                          |
| `ota.bootConfirmationMilliseconds` | New-image boot confirmation deadline installed in the immutable USB bootstrap settings.                               |
| `ota.verificationSeconds`          | Hub deadline for a queued image to report a verified startup.                                                         |
| `ota.pollMilliseconds`             | Minimum interval between device image reports and download checks.                                                    |
| `ota.historyLimit`                 | Maximum retained image runs per Pico.                                                                                 |

OTA preserves the root bootstrap, device credentials, trusted CA and user files. It updates managed application modules and settings in separate slots. Replacing MicroPython/UF2 or the bootstrap requires USB imaging.

### Module execution

`moduleRuntime` defines the MicroPython module supervisor. Wi-Fi runs on the main core; separately supervised asynchronous module tasks run on the other core. Tasks have independent namespaces, configuration, cancellation and retry state. They share the MicroPython heap and cannot provide OS memory isolation.

| Setting                             | Meaning                                                    |
| ----------------------------------- | ---------------------------------------------------------- |
| `moduleRuntime.maxPendingRequests`  | Bound on queued module requests awaiting the Wi-Fi worker. |
| `moduleRuntime.maxErrorCharacters`  | Maximum length of a reported module error.                 |
| `moduleRuntime.catalog`             | Supported module definitions.                              |
| `moduleRuntime.catalog[].id`        | Module identifier used by imaging and management.          |
| `moduleRuntime.catalog[].entry`     | Python entry file that exports the module task.            |
| `moduleRuntime.catalog[].resources` | Files bundled with that module.                            |

Provisioning derives module retry and idle timings from the stream settings, and management cadence from the telemetry settings and the activation deadline from the OTA settings. Each installed module has its own configuration and code version in `modules.json`. Module packages contain an entry file, its resources and `module.json`; they can be installed or updated without restarting unrelated tasks. Full application imaging updates the supervisor and restarts the Pico.

| Setting                          | Meaning                                                                   |
| -------------------------------- | ------------------------------------------------------------------------- |
| `moduleRuntime.catalog[].config` | A module's declared defaults, or null for its generated hardware profile. |

Additional modules provide an entry file, resources, defaults and a feature definition in the catalog. The supervisor loads them without module-specific lifecycle code.

Generated `module_settings.json` documents these runtime fields:

| Field                                       | Meaning                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `module_settings.catalog`                   | Module entry files and resources.                                         |
| `module_settings.maxPendingRequests`        | Maximum pending requests across module tasks.                             |
| `module_settings.maxErrorCharacters`        | Bound on displayed module errors.                                         |
| `module_settings.retrySeconds`              | Initial module restart backoff from stream settings.                      |
| `module_settings.retryMaxSeconds`           | Maximum module restart backoff from stream settings.                      |
| `module_settings.pollMilliseconds`          | Inter-core message polling delay from stream settings.                    |
| `module_settings.reportMilliseconds`        | Module management cadence from telemetry settings.                        |
| `module_settings.activationMilliseconds`    | Deadline for a changed module to initialize.                              |
| `module_settings.consoleResumeMilliseconds` | Wi-Fi resume delay after USB REPL operations, from host polling settings. |
| `module_settings.maxModuleDataBytes`        | Maximum published module state, from request-size settings.               |

Modules have independent configuration in `modules.json`. Health `intervalSeconds` stays synchronized with the hub's device interval, while `lowHeapBytes` controls its degraded-health threshold. Hardware module settings come from the documented stream, fan, sensor and telemetry settings. OTA settings come from the documented OTA section. Wi-Fi and hardware tasks share the MicroPython heap; peripheral tasks use cooperative scheduling on the second core. USB REPL operations pause the Wi-Fi worker while peripheral tasks continue. Full runtime and MicroPython imaging restart the Pico.

| Setting                            | Meaning                                                          |
| ---------------------------------- | ---------------------------------------------------------------- |
| `moduleRuntime.workerStackBytes`   | Stack allocated to the peripheral task worker.                   |
| `moduleRuntime.dataDirectory`      | Root directory for persistent, private module workspaces.        |
| `module_settings.workerStackBytes` | Peripheral worker stack from module runtime settings.            |
| `module_settings.dataDirectory`    | Private module workspace directory from module runtime settings. |

Module code uses `context.load` and `context.read_json` for its declared resources, `context.data_file` for private persistent files, and `context.spawn` for owned subtasks. The supervisor cancels all owned subtasks and runs registered `context.on_close` callbacks when the module stops. Kernel file access uses absolute Pico paths. The modular runtime requires the current USB bootstrap; every USB image includes it automatically.

| Setting                            | Meaning                                           |
| ---------------------------------- | ------------------------------------------------- |
| `moduleRuntime.maxModuleDataBytes` | Maximum serialized state published by one module. |
| `module_settings.maxMessageBytes`  | Request-size limit from the module report budget. |

| Setting                        | Meaning                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `moduleRuntime.maxReportBytes` | Maximum module report and inter-core request size, shared by firmware and backend. |
