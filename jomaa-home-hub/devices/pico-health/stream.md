# Raw I²C capture settings

`stream.json` configures active reads of attached I²C devices. Sampling runs on the Pico's second core while the first core sends captures and health reports over verified HTTPS. Each bus has a bounded pending buffer. A full buffer counts discarded samples in `dropped`; empty intervals need no data buffer. Uploads reuse their sequence until acknowledged.
Health and capture uploads share one verified TLS connection. Each response is fully consumed before the next request. Transport failures close the connection and use Wi-Fi backoff; rejected module requests return to their owning task without reconnecting the radio.

| Setting                   | Meaning                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `espUart`                 | External ESP8285 radio's hardware UART and buffers.                                                                                                  |
| `espUart.id`              | Hardware UART controller.                                                                                                                            |
| `espUart.tx`              | GPIO carrying UART output to the radio.                                                                                                              |
| `espUart.rx`              | GPIO carrying UART input from the radio.                                                                                                             |
| `espUart.baud`            | Radio UART baud rate.                                                                                                                                |
| `espUart.rxBufferBytes`   | UART receive buffer capacity for incoming TLS records.                                                                                               |
| `espUart.txBufferBytes`   | UART transmit buffer capacity.                                                                                                                       |
| `buses`                   | I²C controllers sampled by this Pico.                                                                                                                |
| `buses[].id`              | Hardware I²C controller identifier.                                                                                                                  |
| `buses[].sda`             | GPIO used for SDA.                                                                                                                                   |
| `buses[].scl`             | GPIO used for SCL.                                                                                                                                   |
| `buses[].registers`       | Map from hexadecimal device address to starting register for a register read. Devices without an entry receive a direct raw read.                    |
| `frequencyHz`             | I²C clock frequency.                                                                                                                                 |
| `timeoutUs`               | I²C transaction timeout in microseconds.                                                                                                             |
| `sampleMilliseconds`      | Delay between sampling passes.                                                                                                                       |
| `scanMilliseconds`        | Interval between address scans on each configured bus.                                                                                               |
| `readBytes`               | Bytes requested from each responding address per sampling pass. The sensor's protocol determines whether it needs a register or measurement command. |
| `uploadMilliseconds`      | Minimum delay between capture uploads; networking can make it longer.                                                                                |
| `idleMilliseconds`        | Delay while waiting for a report deadline or AT command reply.                                                                                       |
| `retrySeconds`            | Initial delay after a failed network report.                                                                                                         |
| `retryMaxSeconds`         | Maximum delay after consecutive network failures.                                                                                                    |
| `joinTimeoutMilliseconds` | Deadline for a Wi-Fi connection to receive an address.                                                                                               |
| `joinPollMilliseconds`    | Interval between Wi-Fi address checks.                                                                                                               |
| `lowHeapBytes`            | Free heap threshold that marks a health report degraded.                                                                                             |
| `socketTimeoutSeconds`    | Native socket request and radio TCP connection timeout.                                                                                              |
| `requestTimeoutSeconds`   | Deadline for each request on the external radio TCP stream, including the initial TLS handshake.                                                     |
| `maxResponseBytes`        | Maximum HTTP body, headers or AT command response accepted by the Pico.                                                                              |
| `maxStatusLineBytes`      | Maximum HTTP status line accepted by the Pico.                                                                                                       |

Provisioning reads `i2c.maxDataBytes` from the hub's committed `settings.json` and includes it as `maxDataBytes` in the installed stream settings. This bounds each pending bus buffer and matches the receiver's request contract.

Each successful read contributes its address byte, a two-byte big-endian data length, and the unmodified sensor bytes to the capture. The reserved length `0xffff` is followed by an error code: read failure or scan failure. These records indicate failed capture, and increment `dropped`. A capture with no responding addresses has an empty data string. The live device view shows the complete hexadecimal capture; `i2c_logs` retains a lossless compressed representation.

| Setting                    | Meaning                                                                |
| -------------------------- | ---------------------------------------------------------------------- |
| `ntpHost`                  | NTP server used by native Wi-Fi and the external radio.                |
| `clockTimeoutMilliseconds` | Deadline for the radio to obtain a valid clock when none is available. |
| `clockPollMilliseconds`    | Interval between radio clock checks.                                   |
| `clockMinYear`             | Earliest accepted radio clock year.                                    |
| `clockMaxYear`             | Latest accepted radio clock year.                                      |

Radio startup reuses the configured Wi-Fi association and waits for a usable address. Clock setup uses a valid radio clock immediately; it configures SNTP only when the current clock is unavailable.

| Setting                    | Meaning                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `atCommandTimeoutSeconds`  | Default deadline for an AT command reply.                                  |
| `tcpPollMilliseconds`      | Delay while the UART stream waits for readable or writable TCP data.       |
| `escapeGuardMilliseconds`  | UART quiet interval before and after the transparent-mode escape sequence. |
| `escapeDrainMilliseconds`  | Pause before draining the escape command response.                         |
| `promptDrainMilliseconds`  | Pause before draining the TCP send prompt.                                 |
| `radioJoinTimeoutSeconds`  | Deadline for the radio's association command.                              |
| `radioResetMilliseconds`   | Pause after resetting the radio.                                           |
| `radioCloseTimeoutSeconds` | Deadline for closing the radio TCP connection.                             |

Wi-Fi runs on the main core. Health, I²C, PWM, MCP9808, internal temperature and OTA each run as a separately supervised asynchronous task on the peripheral core. The Wi-Fi worker connects and sends its authenticated module report before starting peripheral tasks. I²C sampling and uploads are separate owned subtasks, so sampling continues during network backoff. Each module has its own configuration and retry state; failures do not restart peer tasks or reconnect the radio. Module updates preserve configuration and stopped state. Full runtime imaging restarts the Pico.
