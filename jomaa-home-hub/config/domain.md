# Domain settings

The hub reads `config/domain.json` at startup. Its default listener uses the port from the hub deployment origin. Protocol field ranges remain fixed across callers.

| Setting                        | Meaning                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `sqliteBusyMs`                 | Maximum time a local store waits for a conflicting SQLite write.                   |
| `layout`                       | Process settings for locked light and room edits.                                  |
| `layout.timeoutMs`             | Maximum time allowed for one layout operation.                                     |
| `layout.maxBytes`              | Output bound for the validated layout from the writer.                             |
| `layout.command`               | Python executable and hub-relative writer script.                                  |
| `matter`                       | Endpoint defaults, persistent files and controller scheduling.                     |
| `matter.endpoint`              | Endpoint selected for a light with no explicit endpoint.                           |
| `matter.minKelvin`             | Warm end of the range when the controller and layout omit one.                     |
| `matter.maxKelvin`             | Cool end of the fallback range.                                                    |
| `matter.maxNodeIdAttempts`     | Maximum number of node IDs tried for one commissioning operation.                  |
| `matter.inventoryFile`         | File inside Matter storage for names and observation timestamps.                   |
| `matter.otaDirectory`          | Directory inside Matter storage for pending updates.                               |
| `matter.initialRetryMs`        | Delay after the first controller start failure.                                    |
| `matter.maxRetryMs`            | Upper bound for the controller start retry delay.                                  |
| `matter.probeMs`               | Time between diagnostic polls of available nodes.                                  |
| `govee`                        | Cloud transport settings. The API key stays in the environment.                    |
| `govee.baseURL`                | HTTPS origin of the Govee API.                                                     |
| `govee.timeoutMs`              | Deadline for a single cloud call.                                                  |
| `govee.maxBytes`               | Maximum response size accepted by the cloud adapter.                               |
| `health`                       | Health history and device reporting defaults.                                      |
| `health.retentionDays`         | Default retention when the deployment supplies no override.                        |
| `health.intervalSeconds`       | Default heartbeat interval for a newly enrolled reporter.                          |
| `health.reportMinimumMs`       | Minimum time between distinct registered reports.                                  |
| `health.offlineMinimumSeconds` | Minimum grace period before a reporter goes offline.                               |
| `health.offlineIntervals`      | Number of missed reporting intervals allowed, subject to the minimum grace period. |
| `health.logLimit`              | Default records per health history page.                                           |
| `health.logMax`                | Maximum requested records per health history page.                                 |
