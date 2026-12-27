# SSH provisioning settings

The SSH declaration supplies the public route and the local origin. The server accepts only a loopback origin. The deployment configuration in `jomaa-deploy/config.json` supplies the user unit directory, the GitHub API and the tunnel repository, release and download timeout. Both Python setup commands use the SSH declaration. Client trust comes from the checked-in `known_hosts` file.

| Key | Purpose |
| --- | --- |
| `client` | Defaults for the Python SSH client setup command. |
| `client.alias` | SSH host alias unless the caller supplies `--alias`. |
| `client.user` | Login account unless the caller supplies `--user`. |
| `client.binary` | Destination for the verified Linux release when the program is absent from PATH. |
| `client.releaseTimeoutSeconds` | Time allowed to retrieve the release metadata and published digest. |
| `client.instructions` | Download instructions shown when Homebrew is unavailable. |
| `server` | Settings for the separate user daemon. |
| `server.binary` | SSH daemon used to validate and serve the configuration. |
| `server.state` | Private directory for the daemon configuration, host key and PID file. |
| `server.unit` | Service unit name under the user's systemd directory. |
| `server.commandTimeoutSeconds` | Deadline for each provisioning command. |
| `server.loginGraceSeconds` | Time the daemon gives a client to authenticate. |
| `server.maxAuthTries` | Maximum attempts permitted for one connection. |
| `server.restartSeconds` | Time between service restarts. |
