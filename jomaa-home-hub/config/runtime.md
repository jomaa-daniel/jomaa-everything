# Runtime settings

| Setting                | Use                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `commandTimeoutMs`     | Deadline in milliseconds for ordinary device operations.                                                           |
| `commissionTimeoutMs`  | Deadline in milliseconds when registering or commissioning a node.                                                 |
| `requestTimeoutMs`     | Milliseconds allowed to receive a complete HTTP request.                                                           |
| `headersTimeoutMs`     | Milliseconds allowed for the headers, within the request deadline.                                                 |
| `closeTimeoutMs`       | Milliseconds to drain existing connections before closing remaining sockets.                                       |
| `pruneIntervalMs`      | Milliseconds between health and session cleanup passes.                                                            |
| `bodyBytes`            | Maximum ordinary JSON or CLI body in bytes.                                                                        |
| `reportBytes`          | Default device report and device management body limit in bytes. I²C capture and USB imaging use their own limits. |
| `reportRetrySeconds`   | Retry delay returned to throttled reporters.                                                                       |
| `loginFailures`        | Per-client failure budget for each limiter.                                                                        |
| `globalFailures`       | Failure budget shared among clients with recent failures.                                                          |
| `loginWindowMs`        | Milliseconds a failed sign-in counts against a budget.                                                             |
| `limiterClients`       | Tracked client count that triggers expired-entry cleanup.                                                          |
| `healthDatabase`       | Default private health database location relative to the hub working directory.                                    |
| `organizationDatabase` | Metadata database filename beside the health database.                                                             |
| `layout`               | Default layout file passed to the topology loader.                                                                 |
| `fabric`               | Default directory for persistent Matter pairing state.                                                             |
