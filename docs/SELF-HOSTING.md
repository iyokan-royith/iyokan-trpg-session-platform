# TRPG Session Platform (B4) — self-hosting

This package runs the repository's actual `npm start` entry point (`tsx src/server/main.ts`). The project's `engines` field allows Node.js 22+. The earlier Node 22 CommonJS named-import failure has been fixed by importing bcdice through its default export. The isolated fix was exercised on Node 22 and 26, including real WebSocket dice rolls; final public-clone verification remains separate. The supplied image therefore uses a real, verified `node:26-bookworm-slim` image, where the exact start script was exercised. Re-test the project before choosing an older runtime. This is a single-process, in-memory beta server, not a durable service. Rooms, tokens, chat, and uploaded image bytes disappear on restart, crash, OOM, or deployment replacement. There is no persistence volume or multi-instance coordination.

## Choose a profile

- **Default: `SERVER_PROFILE=selfhost`**. Keeps the current self-hosting behavior: client served at `/` and `/index.html`; 30-minute idle expiry; no forced lifetime; no IP-based rate limits, room count cap, or aggregate-image byte cap; 20 MiB per image and 200 MiB per room; declared MIME is trusted; PNG/JPEG/GIF/WebP/SVG accepted. Room state, collection counts, chat history, participant history, message size, image metadata counts, and simultaneous upload reads remain bounded. Per-connection message frequency limiting is disabled by default in selfhost; configure it explicitly if needed.
- **Public: `SERVER_PROFILE=public`**. API-only (`GET /` is 404); 10-minute idle expiry; 24-hour maximum room lifetime; limits of 10 room creations/hour, 120 WebSocket connections/10 minutes, 120 image uploads/10 minutes; 20 rooms; 1.2 GiB aggregate images; WebP/JPEG only, verified against file bytes; 10 MiB/image and 100 MiB/room. `VERIFY_IMAGE_CONTENT=false` and SVG are rejected in this profile. State, WS, metadata-count, and upload-concurrency defaults are listed below.

Profile defaults are defined in `src/server/config.ts`; any supported environment setting below overrides its default subject to validation. `SERVER_PROFILE` is the only switch needed to select public defaults. Public profile is not a complete deployment security boundary: use HTTPS, firewalling, and a trusted reverse proxy as appropriate.

## Docker Compose

Copy `Dockerfile`, `.dockerignore`, and `compose.yaml` beside the fixed source tree (or merge these files into a checkout). Use a protected `.env` file; never commit it. Generate an admin secret only if you need the delete-room endpoint:

```sh
umask 077
openssl rand -base64 48
```

Save the output in a secret manager or permission-restricted `.env` as `ADMIN_KEY=<generated-value>`. It must be at least 32 characters. If unset, admin deletion is disabled and returns 404; the server emits a warning for public profile. Do not paste the key into shell history, tickets, or logs.

The compose defaults bind the host port to `127.0.0.1:8787`, suitable behind a local TLS reverse proxy. Change `PUBLISH_PORT` if needed; do not expose the application port directly to the Internet. Start self-host mode:

```sh
docker compose up -d --build
```

Start public API mode (including an optional header from a trusted proxy):

```sh
SERVER_PROFILE=public PUBLISH_PORT=18787 docker compose up -d --build
```

On PowerShell, set environment variables with `$env:SERVER_PROFILE='public'` first. `ADMIN_KEY` can also be set via the environment or `.env`. Stop with `docker compose down`; this terminates the process and irretrievably discards all active rooms/images. `restart: unless-stopped` restarts after process/host failure, but cannot restore in-memory data.

## Environment variables

Values are derived from `src/server/config.ts`; sizes are bytes and times are milliseconds. `0` means unlimited for `MAX_TOTAL_IMAGE_BYTES` and `MAX_ROOMS`, and disables a rate limit when used as a rate-limit `*_MAX`.

| Variable | Self-host default | Public default | Meaning |
|---|---:|---:|---|
| `SERVER_PROFILE` | `selfhost` | explicitly set `public` | Selects default set; only `selfhost` or `public` |
| `PORT` | `8787` | `8787` | Listener port |
| `HOST` | `0.0.0.0` | `0.0.0.0` | Listener address; container must bind `0.0.0.0` internally |
| `ROOM_IDLE_TTL_MS` | `1800000` | `600000` | Destroy room after empty for this duration |
| `ROOM_MAX_LIFETIME_MS` | `0` (unlimited) | `86400000` | Absolute room lifetime; 0 disables |
| `ROOM_EXPIRY_WARNING_MS` | `1800000` | `1800000` | Warning lead time before forced expiry |
| `ADMIN_KEY` | unset | unset | Admin deletion key; minimum 32 chars; unset disables delete endpoint (404) |
| `CLIENT_IP_HEADER` | unset | unset | Header name whose client IP is trusted; only configure behind a proxy that overwrites it and blocks direct access |
| `RATE_LIMIT_ROOM_CREATE_MAX` | `0` | `10` | Room creation count per window |
| `RATE_LIMIT_ROOM_CREATE_WINDOW_MS` | `3600000` | `3600000` | Room creation window |
| `RATE_LIMIT_WS_CONNECT_MAX` | `0` | `120` | WebSocket connection count per window |
| `RATE_LIMIT_WS_CONNECT_WINDOW_MS` | `600000` | `600000` | WebSocket window |
| `RATE_LIMIT_IMAGE_UPLOAD_MAX` | `0` | `120` | Image upload count per window |
| `RATE_LIMIT_IMAGE_UPLOAD_WINDOW_MS` | `600000` | `600000` | Upload window |
| `MAX_IMAGE_BYTES` | `20971520` | `10485760` | Maximum one image |
| `MAX_ROOM_IMAGE_BYTES` | `209715200` | `104857600` | Maximum image bytes in one room |
| `MAX_TOTAL_IMAGE_BYTES` | `0` (unlimited) | `1288490188` | Aggregate image bytes across rooms (public default is floor(1.2 GiB)) |
| `MAX_ROOMS` | `0` (unlimited) | `20` | Concurrent room limit |
| `ALLOWED_IMAGE_TYPES` | `image/png,image/jpeg,image/gif,image/webp,image/svg+xml` | `image/webp,image/jpeg` | Comma-separated supported MIME list; public cannot include SVG |
| `VERIFY_IMAGE_CONTENT` | `false` | `true` | Verify image signature and declared type; public cannot disable |
| `SERVE_CLIENT` | `true` | `false` | Serve bundled client at `/` and `/index.html` |
| `CLIENT_FILE` | `clients/standalone/index.html` | same | Path served when `SERVE_CLIENT=true` |
| `SELF_HOST_URL` | `https://github.com/iyokan-royith/iyokan-trpg-session-platform` | same | Help URL in full-capacity errors |
| `WS_MAX_MESSAGE_BYTES` | `1048576` | `1048576` | Maximum WebSocket message |
| `MAX_JSON_BYTES` | `16777216` | `16777216` | Maximum JSON body for `PUT /state` |
| `MAX_ROOM_STATE_BYTES` | `67108864` | `16777216` | Maximum serialized room state bytes |
| `MAX_ROOM_CHARACTERS` | `500` | `500` | Characters per room (protocol maximum) |
| `MAX_ROOM_PIECES` | `500` | `500` | Pieces per room (protocol maximum) |
| `MAX_ROOM_PANELS` | `500` | `500` | Panels per room (protocol maximum) |
| `MAX_ROOM_TABS` | `32` | `32` | Tabs per room; minimum 1 |
| `MAX_ROOM_MESSAGES` | `5000` | `5000` | Retained chat messages per room |
| `MAX_CHARACTER_EXT_BYTES` | `16384` | `16384` | Serialized `ext` bytes per character |
| `MAX_ROOM_PARTICIPANTS` | `500` | `500` | Connected participants plus disconnected participant history |
| `RATE_LIMIT_WS_MESSAGES_PER_SECOND` | `0` | `30` | Incoming WS message rate per connection; 0 disables |
| `RATE_LIMIT_WS_BURST` | `0` | `60` | Incoming WS burst allowance per connection; 0 disables |
| `MAX_CONCURRENT_IMAGE_UPLOADS` | `8` | `8` | Concurrent upload body reads process-wide |
| `MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP` | `2` | `2` | Concurrent upload body reads per client IP |
| `MAX_ROOM_IMAGES` | `1000` | `1000` | Image metadata items per room |
| `MAX_TOTAL_IMAGES` | `20000` | `20000` | Image metadata items across all rooms |

Invalid values fail startup. Public profile also rejects a disabled content verifier and SVG. Keep rate-limit windows positive when the corresponding maximum is nonzero. `MAX_ROOM_TABS` cannot exceed 32; the protocol collection ceilings and `MAX_CHARACTER_EXT_BYTES` are maxima, so environment values cannot raise them. Upload concurrency settings must be positive.

The byte, count, and concurrency limits are distinct. `MAX_ROOM_IMAGES` is a per-room metadata count ceiling; exceeding it is `STATE_LIMIT` (HTTP 413). `MAX_TOTAL_IMAGES` is the process-wide metadata ceiling; exceeding it is `STORAGE_FULL` (HTTP 503). Global image-byte exhaustion is also `STORAGE_FULL` (HTTP 503); room-count exhaustion is `SERVER_FULL` (HTTP 503). Concurrent-upload saturation returns `RATE_LIMITED` (HTTP 429, `Retry-After: 1`). Room state or collection limit errors use `STATE_LIMIT` (HTTP 413).

Image capacity is reserved/checked before the request body is read. Consequently a retry with a hash already stored may still be rejected before body consumption with `STORAGE_FULL` if the applicable byte capacity is exhausted; duplicate hashes do not bypass admission checks.

## HTTPS, proxy, firewall, and logs

Terminate TLS at a maintained reverse proxy and redirect HTTP to HTTPS. The application itself speaks plain HTTP; never expose it directly on a public interface without a TLS proxy. Allow inbound Internet traffic only to the proxy's HTTPS port (normally TCP/443); firewall the application port so only the local proxy can reach it. Compose binds to loopback by default. For remote proxying, bind only to a private interface and enforce source-address restrictions.

`CLIENT_IP_HEADER` is **not** a general-purpose way to enable trustworthy IP rate limits. Set it only when the immediate trusted proxy strips/replaces the selected header, and firewall the application so clients cannot bypass that proxy. Otherwise a caller can spoof the header and evade per-IP limits. With no header configured, the server uses the transport peer address; behind a proxy this can make every visitor appear to share the proxy IP.

Do not log URL query strings (invite URLs carry `?token=`), request bodies, or `Authorization` headers at the reverse proxy, CDN, container runtime, or monitoring layer. Configure access logs to record only method, path **without query**, status, response size, duration, and a sanitized peer identifier if needed. Never log `ADMIN_KEY`. The application currently prints startup/shutdown information and warnings, not request URLs or tokens. Confirm your proxy's own default logging behavior before exposing it.

## Memory and operational limits

All room state and uploaded bytes are held in process memory. The public aggregate image cap alone permits about 1.2 GiB of image payload, before Node/V8, BCDice tables, room metadata, WebSocket buffers, temporary upload copies, and OS/container overhead. That does **not** establish that a 2 GiB VPS can safely handle the configured maximum; do not treat the cap as a memory budget or set a tight container limit that would silently OOM the process. Provision memory with headroom (a 4 GiB host is the conservative starting point absent a measured workload) and monitor process RSS and host memory. `docs/LOAD-TEST.md` records a measured maximum-load run and its limits; it does not establish safe operation on a 2 GiB VPS.

Only one process/instance is supported: rooms and rate-limit counters are process-local. Do not run multiple replicas behind a load balancer. A restart, upgrade, rollback, crash, or host reboot ends every active room; users must restore from their client-side backup if available. Roll back by stopping the new container and starting the prior known-good image/source, accepting that active sessions are lost. Test upgrades with disposable sessions before scheduling them.

## systemd example

A sample unit is in `systemd/trpg-session.service.example`. It assumes a dedicated `trpg` user and a checkout at `/opt/trpg-session-platform`; the example expects npm at `/usr/local/bin/npm`. If npm is installed elsewhere, update `ExecStart` to the path returned by `command -v npm`. Install dependencies with `npm ci --omit=dev` there and ensure that exact command retains every dependency needed at runtime. The unit uses `npm start`, matching `package.json`. Review and adapt paths, ownership, and environment before installation. This is an example only; it is not executed or validated as an installed system service in this package.

## Endpoints and basic checks

For self-host profile, `GET /` serves the standalone client. For public profile, `GET /` must be 404 by design; API reachability can be checked with `GET /api/systems` (expected 200 JSON). A 404 at `/` in public mode is expected and does not indicate an unhealthy server.
