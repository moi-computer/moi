# Config

`config.json` describes how moi is deployed. A normal local install has no file and needs none. moi reads the file once at startup, so restart moi after changing it, and no API can write it.

It lives in moi's data folder: `MOI_DATA_DIR` if set, otherwise `~/Library/Application Support/moi` on macOS and `~/.local/share/moi` on Linux. A missing file is fine. A broken file or a wrong value prints a warning and falls back to the default, so a bad config never stops moi.

Some options can also be set with environment variables, which win over the file.

```json
{
  "cloudDemo": false,
  "demoInstallUrl": "https://moi.computer",
  "cloudflareAccess": { "teamDomain": "acme", "audience": ["<AUD tag>"] },
  "workspacesDir": "/data/workspaces",
  "agentLauncher": "/opt/moi/bin/agent-run",
  "unixSocket": "/run/moi/web.sock"
}
```

## Demo

| Option           | Env                    | Default                |
| ---------------- | ---------------------- | ---------------------- |
| `cloudDemo`      | `MOI_CLOUD_DEMO`       | `false`                |
| `demoInstallUrl` | `MOI_DEMO_INSTALL_URL` | `https://moi.computer` |

For the public cloud demo. `cloudDemo` blocks creating workspaces (the UI shows a promo instead) and turns off the `moi` system commands except `start` and `version`. `demoInstallUrl` is where that promo links. In demo mode the home page is served at `/demo` instead of `/`, which is left to whatever fronts the demo. If the demo gate must never fail open, set `MOI_CLOUD_DEMO=1` in the environment: an unreadable file can't switch it off.

## Cloudflare Access

| Option                        | Env                                 |
| ----------------------------- | ----------------------------------- |
| `cloudflareAccess.teamDomain` | `MOI_CLOUDFLARE_ACCESS_TEAM_DOMAIN` |
| `cloudflareAccess.audience`   | `MOI_CLOUDFLARE_ACCESS_AUD`         |

For moi behind Cloudflare Access (Zero Trust). moi checks the token Access adds to each request and uses its email as the viewer's profile. `teamDomain` is `acme`, `acme.cloudflareaccess.com` or its https URL. `audience` is the application's AUD tag, or a list of them (comma-separated in the env). Both are needed; with only one, moi trusts nobody and says so. Unset, moi trusts no proxy.

## Managed machines

For a machine that runs moi for an organization in the cloud, where moi and the agent run as different OS users. These three come from the file only, with no env override, so whoever writes the file (the machine's start script) decides them.

| Option          | Default           |
| --------------- | ----------------- |
| `workspacesDir` | `~/moi`           |
| `agentLauncher` | none              |
| `unixSocket`    | none (port 13337) |

All three must be absolute paths.

**`workspacesDir`**: the folder that workspaces created in the UI go into. Use it when the home folder is the wrong place, for example to keep workspaces on a persistent disk.

**`agentLauncher`**: an executable that every agent process starts through: `agentLauncher <command> <args…>`. That covers Claude Code, Codex, function workers, applet builds, installs and chat titles. It must switch to the agent's user, drop anything that user may not have, set `HOME` to the agent's home, and `exec` the command, keeping stdin, stdout and the rest of the environment. Use it to keep the agent out of moi's data folder. When set:

- moi must be able to read and write the agent's files (chat histories, workspaces). The machine grants this; moi doesn't check.
- The agent can't open moi's data folder, so its `moi` CLI works through the running server. That includes `moi remote` and commands in a linked workspace: the server sends their Cloud requests with its own login (see [Which login a command uses](remote-cli.md#which-login-a-command-uses)). `init`, `start`, `service`, `update` and the provider `init`s refuse to run for it; `version` and `status` still work.
- New code that starts agent processes must use `agentCommand()` or `claudeCodeSpawn()` from `server/agent-launcher.ts`, or it runs as moi's user.
- [Remote file operations and shells](remote-cli.md#remote-operations) use the same launcher. Managed Linux hosts need `libacl` or GNU `cp` for ACL preservation, setgid workspace directories shared by the service and worker, and a size-limited tmpfs at `/dev/shm`. Shells require `/usr/bin/bwrap` with user, PID and network namespaces.
- Each shell gets a fresh `/etc` with a synthetic `agent` user and group matching the shell's numeric IDs. Only the system's `/etc/alternatives` tool links are mounted read-only when present, so aliases such as `awk`, `which` and `cc` work. If a private proc mount is unavailable, `/proc` stays empty. Never bind the entire host `/etc` or `/proc` instead.

To exercise the empty `/proc` fallback on Linux, run `MOI_TEST_BWRAP=1 bun test server/operations/sandbox.test.ts` with Bubblewrap on `PATH`, user namespaces enabled, and Python 3, Node and `unzip` installed under `/usr`.

**Legacy private files.** A change of launcher does not transfer ownership. For a known denied path, confirm `moi remote access <path> --as-worker --json` reports `EACCES`. Prefer re-extracting from the original archive into a new workspace directory. If ownership transfer is necessary, obtain approval for the exact workspace and files, pause writers, and preserve a restorable snapshot with ownership, mode and ACLs. An operator should change only the owner of verified, service-owned regular files beneath that root, rejecting symlinks, multiple links and paths outside the approved list. Keep service data out of scope. Verify worker access and app behavior, restoring the snapshot on failure. Do not recursively change permissions.

**`unixSocket`**: a socket file the web side listens on instead of port 13337. Put it in a folder only the machine's gateway can open, so nothing else on the machine, the agent included, reaches the API meant for people.

## Not in the config

Cloud deployments enable workspace sharing and live presence. Local deployments disable both. Cloud workspace setup and skill updates install the collaboration guide and applet types automatically.

For future startup experiments, see the [ExperimentalFeatures implementation guide](experimental-features.md). It preserves the previous CLI-only flag pattern, including server enforcement and browser config.
