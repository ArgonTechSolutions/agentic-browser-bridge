# Connected mode (experimental)

For multiple owners, see the [shared gateway](shared-gateway.md). The steps below describe personal mode.

For Windows and Arch Linux with a native tray and session-scoped file transfer, see the [desktop pilot](desktop.md).

Run an agent on one Linux host and Chromium on another without SSH into the browser machine. The device initiates WSS. The gateway accepts only device connections on its WebSocket route. Agent traffic and administration stay on a private Unix socket.

```text
MCP client → gateway mcp (stdio) → gateway.sock → gateway serve
                                                      ↑
                                           TLS proxy /device
                                                      ↑ WSS
Chromium ← workspace ← abb mcp (stdio) ← device run ──┘
```

## Before linking

Use a trusted, single-user gateway. All processes with access to the gateway account can administer its devices and use their shared browsers. A device trusts the gateway and TLS terminator with browser actions, page data and screenshots. Only pair to a host you control. Use a separate ABB workspace and restrict browser egress outside the application if the LAN must be inaccessible. The connector validates browser tools and arguments, but Chromium can still reach sites available from its network, including through redirects. The Linux CLI device does not forward shell, CDP, viewer or file operations. Only the desktop device supports file transfers.

For the Linux CLI setup, both hosts need this checkout, Node 24+ and `npm ci --ignore-scripts` at its root. The device needs a running Linux ABB workspace with `abb` on PATH and access to its owning rootless Docker context. The gateway needs neither Docker nor a browser. The standalone installation remains independent.

## Link once

On the gateway host set the following directory in each administrative shell. Use private locations outside the checkout on both hosts.

```sh
export ABB_CONNECTED_DIR="$HOME/.local/state/abb-gateway"
npm run gateway -- serve
```

The foreground gateway binds 127.0.0.1:8787. [Choose a network route and check WSS from the device](device-network.md). Route exactly `/device` through a trusted TLS reverse proxy with WebSocket upgrade support, handshake rate limits and idle timeout above 45 seconds. Preserve the Origin header. Browser-originated connections are rejected. Keep the endpoint private during evaluation. Plain ws is accepted by the client only on 127.0.0.1 for local testing. No automatic ingress configuration is included.

In a second gateway shell with the same directory, run `npm run gateway -- invite "Office PC"`. Copy the code privately. Only the newest invitation is valid. It expires in five minutes, on use or on gateway restart.

On the device, choose the existing workspace explicitly, verify the displayed origin and workspace, confirm and paste the invitation in the local terminal.

```sh
export ABB_CONNECTED_DIR="$HOME/.local/state/abb-device"
export ABB_WORKSPACE=dedicated
npm run device -- pair wss://bridge.example.org/device
npm run device -- run
```

The client stores the endpoint, workspace name, device ID and bearer credential in a mode-0600 file in the private directory. Protect this file like a password. The gateway stores a token digest. A lost pairing response requires revoking the orphaned entry and issuing another invitation. Re-pair into a fresh directory. The device retries a dropped connection with backoff and stops on revoked credentials. Each connection uses a fixed local `abb mcp` command. Keep the same user, ABB home and Docker context across restarts.

For login startup, the optional [device](../apps/client/abb-device.service) and [gateway](../apps/gateway/abb-gateway.service) systemd user units replace their respective foreground commands. They assume a checkout at `~/agentic-browser-bridge` and the directories above. Review paths and Docker environment before installing the relevant unit under `~/.config/systemd/user/`. Enable that unit with the user service manager. No system services or tunnels are required by the client.

## Use from an agent

Register a separate stdio server on the gateway host, using absolute paths. Invoke Node directly to keep stdout clean.

```toml
[mcp_servers.browser_connected]
command = "/usr/bin/node"
args = ["/absolute/path/to/apps/gateway/index.js", "mcp"]
env = { ABB_CONNECTED_DIR = "/absolute/path/to/.local/state/abb-gateway" }
```

1. Call `browser_devices` and pass an online ID to `browser_select_device` as `device`. Each stdio session has its own selection. An optional `ABB_DEVICE_ID` sets an initial selection.
2. Check `browser_status`, then refresh `browser_tabs` before acting. On the standalone Linux workspace, the viewer starts in human control. Explicitly return control to the agent before browsing. Desktop devices have their own tray controls.
3. Wake and suspended-tab tools require the desktop worker. Call `browser_release` when done. Selection does not provide exclusive ownership. Coordinate agents sharing one workspace. The gateway permits one in-flight call per device.
4. After a disconnect, check the page before retrying. A pending action may have completed. Calls are never queued for replay and the gateway never silently switches devices.

Use `npm run gateway -- devices` to inspect links and `npm run gateway -- revoke DEVICE_ID` to disconnect a device and invalidate its credential. Revocation cannot undo completed actions or remove the browser profile. Stopping the client disconnects it without revoking the link.

## Verification

Run `npm run test:connected` with Chromium and OpenSSL available. The test uses disposable state, a local TLS proxy and the real stdio adapters. A fixture replaces the installed Docker launcher. Separate machines, service startup, public ingress and Windows packaging require separate acceptance.

### Preferred device and fallback

Set both `ABB_DEVICE_ID` and `ABB_FALLBACK_DEVICE_ID` in the MCP process
environment to enable automatic selection. Use the IDs returned by
`browser_devices`. If the preferred device is paired but offline, the first
browser or file tool can select the named online fallback. A missing preferred
record, two offline devices or a failed list request leaves the session
unselected. It can try again on the next call. No other device is eligible.

The first selection is pinned for that MCP session, even after release or a
disconnect. Use `browser_select_device` to change it explicitly, then refresh
status and tabs. Never replay a failed action against another profile.

Run `node apps/gateway/index.js status` in the same environment for a device
table. The star identifies the next configured selection. In MCP use
`browser_devices` with `{"details":true}`. Detailed status checks require
browser operation permission and do not wake sleeping browsers. A connected
browser can be sleeping, running, busy, paused or unknown. Offline only means
the gateway has no active device connection. Tray pause, private mode, Chrome
setup and network loss can all look identical. Choose Resume in the tray after
setup. Use Sleep to stay available while freeing memory.

A phone can send instructions through an agent connected to this MCP host or
run the status command through an existing trusted SSH client. With a shared OIDC gateway, desktop alpha11 or newer and enforced
IAM, the optional [mobile viewer](shared-gateway.md#mobile-viewer) lets a phone
observe or control a dedicated tab. Transfer, recording and pairing approvals
still require the local tray.
