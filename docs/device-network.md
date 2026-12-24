# Connecting desktop devices to a gateway

The device must be able to open **one outbound WebSocket over TLS** to a gateway you control. Tailscale is optional. You can run the whole setup on a private LAN without a VPN or a hosted coordination service.

```text
Windows / Arch desktop or Linux CLI
       │ outbound wss://bridge.example.org/device (TCP 443)
       ▼
Trusted TLS reverse proxy on the gateway host
       │ HTTP/1.1 WebSocket upgrade to 127.0.0.1:8787/device
       ▼
Gateway process ← private Unix socket ← local MCP adapter ← agent
```

The device initiates the connection and receives browser calls over that same connection. It needs no inbound port, SSH server or port forwarding. The agent does not need a route to the device. The browser uses the device's own network for web traffic. [Browser proxy connectors](proxy-connectors.md) and [remote viewer access](private-access.md) are separate features.

## Choose a private route

| Where you use the device | Setup |
| --- | --- |
| Same trusted LAN as the gateway | Give the proxy a stable private address and a DNS name the device can resolve. Limit the listener to that network. |
| Different networks or a roaming laptop | Use a private mesh such as [Tailscale](https://tailscale.com/kb/1312/serve) or a VPN such as WireGuard. Allow only the intended devices to reach the proxy on TCP 443. Check routing and name resolution while away from home. |
| Existing private application gateway | Route the dedicated hostname to the local gateway. Access controls must work for a background WebSocket client without a browser login, cookie or interactive redirect. |

Keep the experimental gateway private. Do not expose its raw HTTP port, MCP socket, browser debugging interface or viewer to the internet. A mesh supplies reachability. Each device still needs its own pairing invitation and revocable credential.

## Configure the endpoint

1. Start the [personal](connected.md#link-once) or [shared gateway](shared-gateway.md). The default listener is `127.0.0.1:8787`. If you use a different port, change the upstream below. A proxy in a separate container has its own loopback interface.
2. Choose a stable name and serve a certificate valid for that name. The desktop must trust its issuer. For an internal CA, configure trust on the device and in the Linux CLI's Node runtime as appropriate. Keep certificate validation enabled.
3. Forward **exactly** `/device` without adding a slash, query or prefix. Preserve any Origin header. The gateway rejects browser-originated upgrades. Allow WebSocket control frames, set idle timeouts above 45 seconds and rate-limit new handshakes. The TLS terminator can see pairing credentials, browser data and transferred files. Use a trusted proxy and disable payload logging.
4. Keep the device's network connection active while the browser sleeps. If the computer itself suspends, the client reconnects after networking resumes. An expired private route or a stopped gateway prevents reconnection.

Example for an existing private NGINX HTTPS virtual host on the same machine. Replace the hostname, private listener address and certificate paths. Adapt the rate limit to your network. See [NGINX WebSocket proxying](https://nginx.org/en/docs/http/websocket.html).

```nginx
# Inside http {}
limit_req_zone $binary_remote_addr zone=bridge_handshakes:1m rate=2r/s;

server {
    listen 192.168.10.20:443 ssl;
    server_name bridge.example.org;
    ssl_certificate     /etc/nginx/tls/bridge.fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/bridge.key;

    location = /device {
        limit_req zone=bridge_handshakes burst=5 nodelay;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 90s;
        proxy_send_timeout 90s;
    }
    location / { return 404; }
}
```

## Check from the device before pairing

An ordinary browser visit to `/` may return 404. Use a native WebSocket client on the device instead. This optional Node 24+ check sends an empty authentication message. It neither creates a device nor consumes an invitation. Replace the hostname first.

```sh
node -e 'const w = new WebSocket("wss://bridge.example.org/device");
w.onopen = () => w.send("{}");
w.onclose = e => { console.log("Close code", e.code); process.exit(e.code === 4003 ? 0 : 1); };
w.onerror = () => { console.error("WebSocket connection failed"); process.exit(1); };
setTimeout(() => { console.error("Timed out"); process.exit(1); }, 8000);'
```

| Result | Next step |
| --- | --- |
| Close code 4003 after sending the empty message | The route reached a gateway that refused unauthenticated access as expected. Continue with [desktop pairing](desktop.md#install-and-link) or [Linux CLI pairing](connected.md#link-once). |
| Name resolution fails or connection times out | Check private DNS, the device's network membership, allowed routes and the proxy listener. |
| Certificate error | Check the exact hostname, issuer trust, certificate chain and expiry. |
| HTTP 401, 403 or login redirect during upgrade | Check the device grant, private publication and whether the proxy requires an interactive login. |
| HTTP 404 or 502 during upgrade | Check the exact path, upgrade headers, upstream port and whether the gateway is running. |
| Real paired client receives 4003 | Verify the intended gateway and device record. Revoke stale records and issue a new invitation if necessary. |

After pairing, check `browser_devices` for the online device, select it, call `browser_status`, then `browser_wake` and `browser_tabs`. Release it with `browser_release`. This verifies the agent path separately from network reachability.
