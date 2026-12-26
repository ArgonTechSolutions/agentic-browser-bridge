# Shared gateway (experimental)

One Linux service can accept desktop connections from several people. Each person
runs the CLI and stdio MCP as their **own Linux account** on that host. Keep
different users in separate OS accounts. Processes running as the same account
can read each other's credentials and staged files. The gateway operator, root,
identity provider and TLS terminator are trusted.

## Choose one mode

| Entry point | Identity | Appropriate use |
| --- | --- | --- |
| `serve` | Private Unix socket owner | [Personal installation](connected.md) |
| `serve-shared` with `tokens` | Operator-assigned immutable ID | Private installations with existing secret distribution |
| `serve-shared` with `oidc` | Exact issuer and subject | SSO with a public client and device authorization |

The server decides the strategy. There is no anonymous or personal fallback in
shared mode. A private network provides reachability. The outbound device WebSocket and optional viewer use the [TLS route](device-network.md). Never proxy the Unix socket.

## Operator setup

Use Node 24+ and `npm ci --ignore-scripts`. Run one process per registry. Use a
dedicated service account with a private 0700 `ABB_CONNECTED_DIR` outside the
checkout. Place `auth.json` there with mode 0600. Give clients a separate trusted
copy of the application or a read-only installation.

Set `ABB_GATEWAY_SOCKET` to an absolute Unix socket path such as
`/srv/abb/run/gateway.sock`. Provision the parent directory in advance, owned by
the service account with the client group, mode **2750**. Its setgid bit gives
the socket the client group. The socket is 0660. Keep the entire path under
trusted ownership with no writable ancestors for client accounts. Only allow
intended users in that group. They do not need access to the registry.

For OIDC, create a dedicated public application restricted to the intended users
at the provider. Enable device authorization and signed ID tokens. Example
`auth.json` with illustrative URLs follows. Use the provider's actual issuer,
client ID, device authorization endpoint, token endpoint and signing key URL.
Preserve any trailing slash in the issuer.

```json
{
  "strategy": "oidc",
  "issuer": "https://id.example.org/application/o/bridge/",
  "clientId": "bridge",
  "deviceEndpoint": "https://id.example.org/application/o/device/",
  "tokenEndpoint": "https://id.example.org/application/o/token/",
  "jwksUri": "https://id.example.org/application/o/bridge/jwks/"
}
```

For [authentik](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/device_code),
verify that the active brand already has a device code flow. Review changes to a
shared brand separately. By default the gateway requests only `openid`, validates the ID
token signature (RS256, PS256 or ES256), issuer, audience, authorized party,
issue time, expiry and subject. Email and display name do not grant ownership.
Use a dedicated client and stable subject mapping. The gateway exchanges the
device code itself. Without renewal it keeps no provider tokens after login.

### Optional session renewal

Set `renewSessions` to `true` and `revocationEndpoint` to the provider's HTTPS
revocation endpoint on the token endpoint's origin. Enable the refresh token
grant and the `offline_access` scope on this dedicated public client. Device
login then requests `openid offline_access`. The provider must issue a refresh
token on login and a signed ID token on each refresh. Use rotating refresh
tokens. The original subject and any configured identity link must stay stable.

The gateway stores one record per session in its own
`ABB_CONNECTED_DIR/sessions` (0700, files 0600). Exclude this directory from
exports and backups. Clients only keep their opaque gateway credential.
Renewal runs on demand at 80% of ID token lifetime or five minutes, whichever
comes first, and on first use after a gateway restart. Idle browsers stay
asleep. An outage blocks renewal until a retry succeeds. Invalid grants end
the local session. After 30 days, sign in again even if rotation still works.
Authorization decisions remain per action. Keep the service clock synchronized.

For the alternative token strategy use this shape instead.

```json
{"strategy":"tokens","accounts":[{"id":"member-01","sha256":"<64 lowercase hex characters>"}]}
```

Provision a distinct 32-byte random value per account through a secret manager.
Encode it as unpadded base64url (43 characters). Store only the SHA-256 digest of
that encoded string in the server configuration. Provision the following
`session.json` privately in that user's client directory with mode 0600.
Never pass credentials as command arguments or commit them. Remove a digest and
restart the service to revoke it. Never recycle user IDs.

```json
{"socket":"/srv/abb/run/gateway.sock","credential":"<encoded credential>"}
```

Start with `node apps/gateway/index.js serve-shared 8787` or adapt the
[systemd user service](../apps/gateway/abb-gateway-shared.service). Check paths,
service account startup after reboot and private route lifetime independently.

## Use the gateway

Each user sets the following in their own shell and MCP environment. Use
absolute paths in client configuration. The client state directory must be
private, owned by the user and distinct from the service directory.

```sh
export ABB_CONNECTED_DIR="$HOME/.local/state/abb-agent"
export ABB_GATEWAY_SOCKET=/srv/abb/run/gateway.sock
# OIDC only, in a private interactive terminal
node apps/gateway/index.js login
# Both shared strategies
node apps/gateway/index.js devices
node apps/gateway/index.js invite Laptop wss://bridge.example.org/device
```

For SSO, open the displayed verification URL on a trusted device, check the
provider and application, then enter only the code from your own terminal.
Never accept someone else's login request. A successful login writes a new
0600 session file. Without renewal the gateway keeps a session digest in memory for eight hours.
Use `node apps/gateway/index.js logout` to revoke the current SSO session.
Restarting the gateway invalidates outstanding invitations and nonrenewable
sessions. Logout deletes the local renewal record and attempts revocation at
the provider. For global invalidation, stop the gateway, revoke provider access
and invalidate stored renewal records before restarting. Provider changes may
take effect at the next renewal. A logout or expiry does not
cancel actions already sent to a browser or remove device pairings.

[Link the desktop](desktop.md#install-and-link) with the private invitation.
Only the latest invitation **per user** works, for five minutes and a single use.
Run the [MCP adapter](connected.md#use-from-an-agent) with both environment
variables. Each process pins its credential at startup. Restart it after login.
Use `browser_devices` and `browser_select_device`. Use `browser_uploads` to find
the account-specific staging directory and `browser_download` for the resulting
path. Files stay in the agent's own state directory under identity-prefixed
folders. Device-side consent still applies.

## Upgrades and verification

The shared registry is `shared-devices.json`. Personal `devices.json` entries
are never assigned to the first person who signs in. Keep the personal gateway
and its endpoint available while testing a separate shared route. Pair each
device explicitly under its owner. A desktop can hold one link at a time.
Returning a re-paired desktop to the original service requires pairing again.
Back up registries privately. Changing strategies or issuer/subject mappings
requires deliberate re-enrollment.

Run `npm run test:connected` with Chromium, OpenSSL and util-linux `script`.
The tests include two clients, synthetic devices, persistence and a temporary
HTTPS OIDC provider. Run `npm run test:desktop` for the desktop harness with
both modes. Verify two distinct real accounts and restart behavior separately
before admitting users.

## Network topologies

Put optional `gateway.json` in the **service** state directory beside
`auth.json`. The same network settings work with personal mode. The port
argument to `serve` or `serve-shared` takes precedence. Without a file the
listener remains HTTP on 127.0.0.1:8787. The agent socket is configured
separately and must stay local.

| Deployment | Listener | TLS termination |
| --- | --- | --- |
| Same host proxy or mesh ingress | Loopback IP | Reverse proxy |
| Separate proxy or container | Private IP or container interface | Trusted reverse proxy on a restricted network |
| Direct WSS | Specific LAN or VPN IP | Gateway with certificate and key |

For a local proxy, forward only WebSocket upgrades to `/device` and set the
address that the desktops will actually use, including a non-default port.

```json
{"listenHost":"127.0.0.1","port":8787,"publicUrl":"wss://bridge.example.org:8443/device"}
```

For a separate proxy, configure the upstream network to accept connections
only from that proxy. Setting `trustedProxy` explicitly permits unencrypted
traffic to the listener. The gateway does not interpret forwarded identity
headers. Do not publish this port directly.

```json
{"listenHost":"10.0.0.8","port":8787,"trustedProxy":true,"publicUrl":"wss://bridge.example.org/device"}
```

For direct TLS, provide absolute paths to a full certificate chain and private
key readable only by the service. Configure renewal separately and restart
the gateway to reload them. A restart ends SSO sessions and invitations.

```json
{
  "listenHost":"10.0.0.8",
  "port":8443,
  "publicUrl":"wss://bridge.example.org:8443/device",
  "tls":{"certFile":"/run/credentials/bridge/fullchain.pem","keyFile":"/run/credentials/bridge/key.pem"}
}
```

When `publicUrl` is set, `node apps/gateway/index.js invite Laptop` prints a
complete private invitation. Explicit WSS addresses still override this
default. The URL does not configure DNS, routing, certificate issuance or
access policy. See [device networking](device-network.md) for verification.

## Optional central authorization for OIDC

An operator can add an `authorization` object to the shared gateway's private
`auth.json`. Omit it for standalone OIDC. The token strategy does not use it.
Keep the existing SSO restriction in place while testing `observe`. This mode
logs the action and outcome (allow, deny, missing_identity or unavailable) and **does not enforce** a denial.
Use `enforce` before opening the identity provider to a wider population.

| Field | Value |
| --- | --- |
| `endpoint` | Trusted HTTPS decision URL, without redirects, query or fragment |
| `dnsServer` | Optional resolver IP for the decision hostname only. Requires a single IPv4 answer. TLS still verifies the hostname. |
| `mode` | `observe` or `enforce` |
| `issuer` | Exact issuer used in the authorization service's identity directory |
| `subjectClaim` | Omit for the same issuer. For different issuers, require an immutable signed custom claim such as `iam_subject` identifying the directory subject |
| `credential` | Dedicated service bearer credential, 43–128 base64url characters, restricted to this application |

Only trust a claim populated by the identity provider from a verified, immutable
identity link. Never derive it from a user-editable profile field. The local
registry remains keyed by the original OIDC issuer and subject. The service
credential lets the gateway assert identities to the policy endpoint. Keep it
out of CLI and desktop installations.

The gateway POSTs JSON with `issuer`, `subject`, `action` and `resource` (the
device ID or `self`). It expects HTTP 200 with boolean `allowed`, `reason`
(`granted` for an allow), string `id` and `revision`, and `expires` in Unix
milliseconds within five seconds. Synchronize clocks. In enforce mode a timeout
(two seconds), invalid response or missing link blocks the operation.

Grant `browser:login` for session issuance, `browser:list` for discovery and
selection, `browser:pair` for invitation and redemption, and `browser:operate`
for browser tools. The optional `browser:upload` and `browser:download` actions
cover staging lists and each transfer step. Existing local consent still applies.
The gateway checks ownership independently. Logout and revoking one's own
device remain available with a valid session during policy outages.

The gateway checks each command before dispatch and before returning results.
While waiting it checks again every three seconds after the previous check
finishes. A denial interrupts the connection. An operation already dispatched
may have taken effect. Inspect state before retrying. No background policy
queries run for idle devices.

## Mobile viewer

Disabled by default. Use a dedicated private HTTPS origin reachable from the
phone, a shared OIDC gateway, enforced IAM and desktop alpha11 or newer. Set
`"viewer": true` alongside `publicUrl` in gateway.json. Keep the existing
`wss://HOST/device` URL. Forward only `/viewer/*` on the same host and port
to the gateway HTTP listener, preserving Host and Origin and disabling caching
and logging of request bodies and cookies. Keep the MCP socket private. Deploy
the gateway with apps/gateway/viewer.js, apps/gateway/viewer/ and
apps/desktop/argon.png. Disable the setting and remove that proxy route to
withdraw the viewer. Restarting the gateway invalidates viewer sessions.

Open `https://HOST/viewer/` from the private network. Start the SSO device flow,
enter the displayed code at the identity provider and return to the original
tab. A separate in-memory OIDC session lasts 30 minutes with a Secure HttpOnly
SameSite=Strict cookie, without refresh or a local MCP credential. IAM checks
login, list and operate. Ownership is checked before device dispatch.

Choose a computer and instance. Refresh the computer list to find new threads.
Wake a sleeping browser explicitly. Frames show a single live HTTP(S) tab,
sampled about once a second while the viewer is visible. Use Ampliar for
local panning. In fitted mode take control to tap, scroll, send text to the
focused field, navigate, open tabs and change viewport dimensions.

When you take control on a phone, each tab you visit fits the available space
and follows rotation. The keyboard and local zoom do not change the remote
size. A custom size overrides automatic fitting until you choose Este móvil.
The gateway keeps the original dimensions per tab in memory for that session,
including across page reloads. Automatic fitting skips sizes outside the
restorable range of 320–2560 by 240–2160 CSS pixels.

Use Listo to restore those dimensions before giving control back to the agent.
If a resize fails, retry Listo after checking the connection. Recovery from
the desktop tray bypasses the viewer and its size restoration.
With desktop alpha12, an agent help request naming a live HTTP(S) tab shows
that tab alone in read-only mode until the phone takes control. The agent
remains blocked. Without an explicit live target there is no preview.
A manual lock from the tray takes precedence. Leaving, logging out or losing
the phone connection does not grant the agent control. Use the tray to
recover an abandoned lock.

The gateway and TLS proxy can see the viewed page and input. Use only trusted
operators. Chrome's address bar, native dialogs, desktop, cross-user sharing,
audio, continuous video and multiplayer are outside this viewer. Use the
desktop for OS prompts, file approvals and sensitive authentication. The
viewer never writes frames to disk. Sites, Chrome and the phone may retain
normal browser data.
