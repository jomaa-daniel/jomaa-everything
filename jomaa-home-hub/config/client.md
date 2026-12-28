# Command-line clients

The hub and onboarding commands load their local origin and unit from the hub deployment declaration, their Govee and Matter defaults from the domain settings, and these client settings.

| Key                     | Purpose                                                                  |
| ----------------------- | ------------------------------------------------------------------------ |
| `requestSeconds`        | Normal authenticated call and credential request deadline.               |
| `statusSeconds`         | Time allowed for the status command to obtain hub health.                |
| `probeSeconds`          | Readiness probe deadline.                                                |
| `commissionSeconds`     | Maximum pairing request time including the hub's commissioning deadline. |
| `usbSeconds`            | Time allowed for one explicit provisioning step on the selected port.    |
| `activationSeconds`     | Time allowed to confirm membership and state after restart.              |
| `activationPollSeconds` | Interval between activation checks.                                      |
| `inventoryDirectory`    | Private directory beneath the hub for the latest discovered devices.     |
| `developmentMatter`     | Development fabric directory relative to the hub.                        |
| `entry`                 | Compiled hub entry point used by the development launcher.               |
