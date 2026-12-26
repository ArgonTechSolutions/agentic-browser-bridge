# Browser Bridge desktop pilot

The tray is a native Go process. It keeps an outbound WSS connection while linked. The first explicit `browser_wake` launches the Node worker and a visible, dedicated browser profile over Playwright pipes. There is no inbound listener on the device. Run the desktop app as your regular account. Anyone controlling the gateway account can use shared tabs, including signed-in sessions and sites reachable from the device network. Use an isolated device or restrict browser network access if the LAN should be out of scope.

## Install and link

First [check the private WSS route from the device](device-network.md). Tailscale is optional. The tray requires a trusted TLS certificate even on a LAN.

- Windows x64 requires Google Chrome Stable and Windows PowerShell. Run `BrowserBridge-Setup-alpha14-x64.exe` in your normal session. The per-user installer bundles Node and installs a Start menu shortcut and a login entry. The silent installer skips opening the app.
- Arch Linux x86_64 uses Google Chrome Stable (`/opt/google/chrome/chrome`, installed separately), Node 24+, Zenity, libsecret, an unlocked Secret Service and a StatusNotifier tray. Install with `sudo pacman -U ./browser-bridge-0.1.0alpha14-1-x86_64.pkg.tar.zst` and open Browser Bridge from the applications menu. A desktop that does not honor XDG autostart needs its own login rule for `browser-bridge --startup`. Verify the initial installer against an independently trusted SHA-256 or the signed manifest. Ed25519 covers the release manifest. Windows Authenticode and pacman package signatures remain separate.

Use **Actualizaciones → Buscar en GitHub** in the tray to check the public
[desktop releases](https://github.com/ArgonTechSolutions/agentic-browser-bridge/releases).
**Consultar a diario** is optional and checks on startup and every 24 hours.
The app queries GitHub directly without a token or device details. The check
looks for a matching desktop package and checksum file among the 30 latest
releases. It opens the release page on request. Alpha8 users must install
alpha9 or later manually once. **Instalar automáticamente en reposo** independently
opts into daily checks and signed updates, including desktop prereleases.
Turn it off to cancel a queued update. Disable both preferences to stop polling.

The launcher stays under pacman ownership in /opt on Arch and in the per-user
Programs directory on Windows. The installed package version describes that
launcher. Read the active version in the tray. Runtime archives live under
`~/.local/share/browser-bridge/versions` or
`%LOCALAPPDATA%\Argon\BrowserBridge\versions`. Updates require no elevated
helper. The launcher verifies and extracts the selected archive on each start.
It waits for all workers and secondary instances to close, including any human
handoff, recording or setup, before restarting the tray. A paused connection
stays paused. The new tray has 90 seconds to signal initialization. If it fails,
the launcher retries the previous version and skips the failed version on
future checks. This check does not establish gateway connectivity.

The release key is pinned in the installed launcher. A new key requires a
manually verified launcher replacement. A missing or corrupt active archive
falls back to the bundled version. Expiry blocks new installs, while an admitted
release can start offline. Local metadata tracks the highest attempted version.
This protects against stale releases from the network, assuming trusted local
storage and clock. For recovery, quit the tray, disable automatic installation
and move only the versions directory aside. Keep credentials and profiles intact.

Quit the tray before upgrading. The dedicated Stable profile lives in `chrome-stable` under the app data directory. Existing Edge and Chromium profiles in `profile` remain separate. Set `ABB_DESKTOP_BROWSER=msedge` on Windows or `ABB_DESKTOP_BROWSER=chromium` on Linux in the tray process environment to use the legacy browser explicitly. No automatic fallback or profile copying occurs.

For a [shared gateway](shared-gateway.md), sign in as the device owner with both client environment variables set. Shared transfers use identity-prefixed folders in that user’s state directory.

In the [gateway](connected.md) owner's private shell with the correct `ABB_CONNECTED_DIR`, run the following using the actual private WSS endpoint.

```sh
node apps/gateway/index.js invite "Laptop" wss://bridge.example.org/device
```

Paste the entire invitation into **Vincular equipo**. Check the displayed server before confirming. Invitations expire in five minutes, on first use, replacement or gateway restart. Keep them out of chat and logs. The client stores the link with Windows DPAPI or Linux Secret Service. Each device needs its own invitation.

Select the device through `browser_devices` and `browser_select_device`, check `browser_status`, then use `browser_wake` and `browser_tabs`. Refresh tab IDs after waking. The profile persists locally. Restoring individual tabs, downloads or unsaved forms is not guaranteed.

## Chrome Sync

Save any unfinished work, choose **Dormir ahora** and then **Configurar Chrome y Sync…** from the tray. This pauses agents and opens the dedicated profile directly in Chrome without Playwright or a debugging port. **Abrir en privado** is for taking over an existing automated session and can still trigger [Google sign-in restrictions](https://support.google.com/accounts/answer/7675428). [Sign in to Chrome](https://support.google.com/chrome/answer/185277) from its profile menu. Choose what to save to the account. A dedicated test account with only bookmarks enabled limits what becomes available to agents. Close the configuration window when finished. Access remains paused until you choose **Reanudar conexión**. Before sharing, close sensitive tabs. Do not send credentials or verification codes to an agent.

To verify Sync, create a uniquely named bookmark in another Chrome signed into the same account and check it arrives here. Close setup, create a second unique bookmark on the other device, then wake the shared browser and check for the marker after the account reconnects. Check that the new marker arrives after restart. An existing bookmark or the absence of a startup flag alone cannot demonstrate account synchronization.

## On-demand tabs

On normal desktop sleep the worker saves the current HTTP(S) tab IDs, titles and full navigation URLs to `abb-tabs.json` inside the dedicated profile. Treat that file as private, including any query strings. Use a fresh tab startup policy in Chrome. Avoid configuring Chrome to restore its previous session or open additional startup pages independently.

After `browser_wake`, Chrome may display an empty window. Use `browser_tabs` for the saved inventory. Entries marked `suspended: true` are metadata, not live tabs in the Chrome tab strip. Call `browser_resume` with one ID to load just that URL, or `browser_open` for a new page. The first operation can reuse the empty startup tab. Listing or inspecting a suspended ID does not navigate. Live tabs stay available until closed, discarded by Chrome or the next sleep.

Restoration makes a new navigation. It does not replay form submissions or retain unsaved input, document state or tab history. Internal pages and blank tabs are excluded. The private session is not checkpointed during private sleep. Manually quitting the browser or a crash may leave the previous inventory. Website activity, extensions and Chrome Sync can still generate their own traffic.

## Tray controls

- **Abrir en privado** disconnects agents before handing over the dedicated browser. Use this before entering credentials. Direct input into shared windows does not automatically suspend agents. **Reanudar conexión** shares the browser again. Pausing persists across restarts.
- **Pausar y cerrar navegador** disconnects and closes the workspace. **Dormir ahora** closes an idle browser while preserving the connection if shared. **Salir** exits the client.
- **Iniciar al entrar en el sistema** toggles per-user login startup. Windows uses the Current User Run key. Arch writes an XDG autostart file on first launch.
- **Desvincular** removes the local link. Also revoke the ID on the gateway. A software uninstall preserves the dedicated profile and may leave credentials if you did not unlink first.

The worker closes after five minutes without tool activity, or one minute after `browser_release`. Status checks do not extend this timer. Private mode and pending human assistance keep the browser awake. A reconnect does not replay interrupted actions.

## Files

Session permission covers both directions for the active desktop browser, including agents using the same gateway and device. The first transfer request opens a local confirmation with a 28-second response window. A release, disconnect, private takeover or sleep ends permission. Finish transfers before releasing the browser.

- `browser_downloads` lists browser downloads tracked during the current shared session. `browser_download` takes an ID and returns a unique local path under the gateway's `ABB_CONNECTED_DIR/downloads`. Only completed copies remain there. Browser-side temporary downloads expire with the workspace.
- Stage regular files directly in `ABB_CONNECTED_DIR/uploads` on the gateway. `browser_uploads` lists eligible files. `browser_upload` takes a file name, tab ID and selector for an HTML file input. It attaches bytes without a separate form submission. A site may upload immediately when the field changes.
- Each transfer is limited to 32 MiB and uses 128 KiB blocks. Paths, symlinks and hard-linked files are rejected for uploads. Avoid hidden files and special characters. Browser content and downloaded files are untrusted. The gateway owner manages retention.

## Build and verify

Use the root npm lockfile, Linux x64, Go 1.27.5, NSIS 3, OpenSSL 3, Python 3, bsdtar with zstd and a verified Windows x64 Node 24 distribution. Point `NODE_WIN_DIR` at the directory with node.exe and LICENSE. Run `apps/desktop/build.sh` from the checkout. Outputs and checksums are in `work/desktop/dist-alpha14`. Building embeds only `apps/desktop/release.pub`. Verify both installer and ZIP
digests against the generated manifest before signing. Keep the encrypted
private key on the signing workstation, outside the checkout and CI. Review the
product, tag, expiry (90 days) and all four digests on that workstation. Sign
the exact file without reformatting it, then verify with a trusted public key.

```sh
openssl pkeyutl -sign -rawin -inkey "$RELEASE_PRIVATE_KEY_PATH" -in manifest.json -out manifest.sig
openssl pkeyutl -verify -pubin -inkey "$RELEASE_PUBLIC_KEY_PATH" -rawin -in manifest.json -sigfile manifest.sig
```

Publish the two installers, both desktop ZIPs, SHA256SUMS, manifest.json and
manifest.sig together under the exact desktop tag. SHA256SUMS supports older
clients and is informational. Verify the signed manifest and compare its digest
for the desired artifact with the local file before first use.

Run `npm run test:desktop` on Linux with OpenSSL and CHROMIUM_PATH. It uses a disposable TLS endpoint, Go test harness with automated consent and accelerated timers, the real gateway MCP and Chromium. For an installed smoke, run the installed Node binary with `test/desktop-installed.mjs` from the installation directory. The smoke uses an empty temporary profile. Neither check proves interactive tray behavior or a real login cycle.

## Local assistance and parallel work (desktop alpha4)

Upgrade the MCP client and gateway as well as the tray. The tray lists up to
100 registered browsers from the same account under **Mis dispositivos**.
Green means connected, gray means unreachable. A paused desktop disconnects
and looks offline to its peers. With IAM, refresh the roster with
`browser_devices` from an authorized session. The list contains names and
connection states only.

The primary profile remains persistent. In each additional MCP thread select
the desktop, then call `browser_new_instance` before any navigation. The tray
identifies up to three extra profiles as Hilo 1–3. They share the existing
device link, start without the primary profile’s cookies or Sync, and have
separate tabs and transfer permissions. Staged folders remain account-wide.
Closing a temporary instance, disconnecting, idle shutdown or releasing it
ends the temporary profile. Save work first. After release, request another
instance or explicitly select the device again for the main profile. Multiple
threads using the default profile still share that profile.

Each `tab` value is an ID within the instance. A single remaining tab can
have ID 6. Count live entries in `browser_tabs` by excluding suspended ones.
Refer to the site by title or domain when asking a person for help.

The pointer stays at the last target for 30 seconds, then fades. Releasing
the session clears it. A human handoff pauses the pointer immediately.
`browser_request_human` locks the requested instance and discards its recording.
During `browser_scroll`, the pointer briefly becomes a narrow indicator
that stretches down for positive pixel values and up for negative values.
With reduced motion enabled the direction is shown without animation.

On the desktop, **Listo · revisar** on the target tab opens the isolated
help window. Starting in alpha14, this local banner stays out of mobile previews and recordings.
When the phone takes over, the desktop button is removed so taps reach the
page underneath. Use **Tomar control** and **Listo** in the mobile toolbar.
The visited page cannot return control. Alternatively, in the
tray, open **Principal** or the matching **Hilo** and choose **Ver solicitud
de ayuda** to open instructions in an isolated, offline Chrome window.
**Mostrar** highlights a matching element. Verify the destination before
entering information. Close sensitive pages, then confirm **Listo, devolver
control al agente** in that window or use **Devolver control** in the tray.
Closing the help window keeps the lock active.

On the same MCP connection, call `browser_wait_for_human` after requesting
help. Each call waits up to 20 seconds for that instance and request. While
waiting, call it again. On `ready: true`, refresh tabs and check the current
page before continuing. Older clients can check `browser_status`. Handback
does not restart a finished chat or replay actions.
File transfer permission and account linking still have separate confirmations.

## PR evidence with Capture

1. Use a clean test profile, open the intended HTTP(S) document and inspect
   it for private content. Start a take with `browser_record_start` and its
   numeric tab ID. Choose **Permitir grabación y envío** on the matching
   instance in the tray within 30 seconds. A previous transfer grant never
   approves recording. IAM requires operation and download access.
2. Perform the real interaction. Keep the same document and viewport. Starting in alpha5, the recorded tab shows a cursor over the target for about 500 ms before a click and short impact strokes on pointer down. Other tabs and normal automation have no added delay. Capture
   includes **visible text** even though it collects no audio or keystroke log.
   It records one tab's renderer frames and trusted pointer events in the
   main document. It temporarily sets an even viewport up to 1920 × 1080.
   Navigation, privacy, disconnect, release or exceeding the 120 second,
   3600 frame or 32 MiB limit can discard a take. Use short separate takes.
3. Call `browser_record_stop` before releasing. It returns a private
   `manifest.json` alongside numbered PNGs in the agent's downloads directory.
   Alternatively use `browser_record_cancel` or **Descartar grabación**.
4. Use the installed Capture plugin's Cirro launcher on the agent host.
   Run `cirro encode-capture /absolute/take/manifest.json -o /absolute/take/recording.webm`
   and inspect the result. Supply the recording and event metadata to Capture
   for editing. Keep raw takes outside the repository. Review before sharing.
   This integration does not change Capture preferences or post to a PR.

## Mobile control (alpha11 and later)

See the [mobile viewer](shared-gateway.md#mobile-viewer). A phone can take over
a shared tab or respond to a help request. A manual tray lock blocks phone
access too. Taking control cancels recordings and file grants. Only return
control after closing any sensitive pages. Use Pause or Private to disconnect.

Starting in alpha12, include the live tab ID in `browser_request_human` for a
read-only preview on the signed-in phone. Only the requested tab is visible
while the agent waits. Closing that tab, taking control on another phone or
using the local tray lock ends the preview. Agents cannot read or interact
with the page during this handoff.
