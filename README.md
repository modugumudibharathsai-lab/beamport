# BeamPort

Path-based localhost tunnels built for showcasing local projects to judges and reviewers without deploying online. Visitors open `https://<relay-host>/t/<tunnel-id>/`. There is no wildcard DNS and no paid custom domain: the relay is a normal Node web service, and the landing page is static.

## Quickstart — 1 command

Start your app first (whatever you normally run — `npm run dev`, `python manage.py runserver`, anything). Then open a terminal and run one command.

**Mac / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.sh | bash -s -- --port 3000
```

**Windows (PowerShell)**
```powershell
iwr https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.ps1 | iex
```

That's it. The command:
- Installs Node dependencies automatically on first run
- Clones the repo into `~/.beamport` (or updates it if already there)
- Connects to the public relay and prints your shareable link + QR code

Replace `3000` with whatever port your app runs on. Add `--subdomain myapp` for a fixed link every time:

```bash
curl -fsSL https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.sh | bash -s -- --port 3000 --subdomain myapp
```

> **No port?** Omit `--port` — the CLI auto-detects your running dev server.

### Already installed? One command to share

```bash
bash ~/.beamport/start.sh --port 3000
```

```
browser  --HTTP / WS / SSE-->  relay /t/<id>/...  --WebSocket-->  CLI  --HTTP / WS-->  127.0.0.1:<port>
```

The CLI speaks only to `127.0.0.1`. Response bodies travel as base64 so images, fonts, and other binary files stay intact. HTML, CSS, and JS assets get root-relative URLs rewritten onto `/t/<id>/`, and streaming responses (SSE / NDJSON) plus WebSockets are forwarded live.

## Features

- **Auto-detect running ports:** Run `node cli/bin/beamport.js` with no `--port` and BeamPort scans common dev ports (`3000`, `5173`, `8000`, `8080`, etc.).
- **Passcode protection + brute-force lockout:** Pass `--token <secret>` to lock the preview. Visitors can enter the passcode via a clean `POST` gate form or open the one-click `?token=...` share link. 5 failed attempts in 5 minutes trigger a 15-minute lockout per IP.
- **Auto-expiring links:** Pass `--expires 30m` (supports `s`, `m`, `h`, `d`, up to `24h`). Expired links show a clean "This showcase link has expired" page (`410`).
- **Pause / Resume kill switch:** Press `p` in the terminal (or click Pause in the local inspector) to show a friendly auto-refreshing "Be right back" screen (`503`) without losing your URL.
- **Read-only mode:** Pass `--read-only` to allow only `GET`, `HEAD`, and `OPTIONS` (blocking `POST`/`PUT`/`PATCH`/`DELETE`).
- **Demo Mode badge:** Pass `--badge "Project · Presenter"` to show a subtle, dismissible floating pill rendered inside Shadow DOM so it never clashes with your app's CSS.
- **Follow Presenter (live co-browsing):** Pass `--follow` (or press `f` / click **Follow** in the inspector) and open the printed **presenter** link so judges automatically mirror your page navigation and scroll position. Viewers can click **Unfollow** anytime to browse solo.
- **Offline snapshot fallback:** If your laptop sleeps or Wi-Fi drops mid-demo, the relay serves the last cached HTML snapshot (with cached CSS inlined) inside a sandboxed frame with a *"Presenter reconnecting…"* bar that auto-reloads when you return.
- **Device-frame preview link:** Append `?frame=mobile` or `?frame=tablet` to any tunnel URL to show desktop judges your app inside a sleek bezel with portrait/landscape rotation and a full-screen button.
- **Terminal QR code & auto-copy:** Zero-dependency Unicode QR code printed right in the terminal for mobile judges, plus automatic clipboard copy of the share link.
- **Local request inspector (`http://127.0.0.1:4040`):** Live SSE dashboard showing visitor count, expiry countdown, request/response headers & body previews (with `cookie`/`authorization` redacted), Pause/Resume, and a **Replay** button.
- **Streaming (SSE) & WebSocket forwarding:** Works with AI token streaming, live chat apps, and real-time demos.
- **HTML, CSS & JS rewriting:** Rewrites root-relative HTML attributes, `srcset`, CSS `url()`/`@import`, static JS module/asset paths, `localhost` `Location` redirects, and `Set-Cookie` `Path=/...`, plus patches `fetch`, `XHR`, `EventSource`, `WebSocket`, and `history.pushState`/`replaceState`.

## Run locally (three terminals)

From the repo root.

**Terminal 1, relay**

```bash
cd server
npm install
npm start
```

The relay listens on `PORT` or **4000**. Health check: [http://localhost:4000/health](http://localhost:4000/health).

**Terminal 2, your app**

```bash
# whatever you already use, for example:
npm start
```

**Terminal 3, CLI**

```bash
cd cli
npm install
node bin/beamport.js --port 3000
```

Open the printed URL (shaped like `http://localhost:4000/t/<id>/`), scan the QR code, or open the local inspector at `http://127.0.0.1:4040`.

PowerShell is the same flow; use `cd server` and `node .\bin\beamport.js --port 3000`.

### CLI flags

| Flag | Meaning |
| --- | --- |
| `--port`, `-p` | Local port to forward. Auto-detected if omitted. |
| `--server`, `-s` | Relay URL (`http://`, `https://`, `ws://`, or `wss://`). Default `ws://localhost:4000`, or `BEAMPORT_SERVER`. |
| `--subdomain` | Optional tunnel id, 3–40 letters, numbers, and hyphens. |
| `--token`, `-t` | Optional passcode (up to 128 chars, or `BEAMPORT_TOKEN`) to protect the showcase. |
| `--expires`, `-e` | Auto-close after duration (e.g. `30s`, `15m`, `2h`, `1h30m`, `1d`; max `24h`). |
| `--read-only` | Allow only `GET`, `HEAD`, and `OPTIONS`. |
| `--follow` | Start with Follow Presenter live co-browsing enabled. |
| `--badge` | Optional text (up to 80 chars) for a subtle dismissible corner badge on HTML pages. |
| `--open` | Open the share link in your default browser once connected. |
| `--inspect-port` | Local inspector port (default `4040`, auto-increments if busy). |
| `--no-inspect` | Disable the local inspector dashboard. |
| `--no-qr` | Skip printing the terminal QR code. |
| `--no-copy` | Skip auto-copying the share link to clipboard. |

```bash
node bin/beamport.js --port 3000 --subdomain beam1 --token judge2026 --expires 2h --read-only --badge "BeamDemo · Team 4" --server https://your-relay.example
```

### Keyboard shortcuts (while CLI is running)

| Key | Action |
| --- | --- |
| `p` | Pause / resume preview |
| `f` | Toggle Follow Presenter mode |
| `c` | Copy share link to clipboard |
| `q` | Reprint QR code |
| `o` | Open share link in browser |
| `i` | Print local inspector URL |
| `Ctrl+C` | Close tunnel and exit |

### Share URL query parameters

| Parameter | Purpose |
| --- | --- |
| `?token=<passcode>` | Unlocks a passcode-protected tunnel, sets an `HttpOnly` session cookie, and redirects to the clean URL. |
| `?frame=mobile` | Wraps the live preview in a rotatable `390×844` mobile bezel. |
| `?frame=tablet` | Wraps the live preview in a rotatable `820×1120` tablet bezel. |
| `?presenter=<key>` | Private presenter link (printed in the CLI & inspector) that enables Follow Presenter controls. |

### Publishing the CLI to npm

See [`cli/README.md`](cli/README.md). `cli/package.json` is ready for public npm publishing (`"files": ["bin", "lib", "README.md"]`).

```bash
cd cli
npm login
npm pack --dry-run
npm publish
```

After publishing, developers can run `npx beamport` directly without cloning the repo.

## Deploy the relay to Render (free)

The root [`render.yaml`](render.yaml) is a Blueprint for the `server` directory. Render injects `PORT`; the process reads it. Free web services spin down after 15 minutes without inbound HTTP or WebSocket traffic, then take about a minute to wake. While the CLI is connected it sends a heartbeat every 25 seconds, which keeps the connection alive.

1. Push this repo to GitHub.
2. In the [Render dashboard](https://dashboard.render.com/), choose **New → Blueprint** and select the repo.
3. Click **Apply**. When the deploy is live, copy the `https://….onrender.com` URL.

Point the CLI at the deployed host:

```bash
node bin/beamport.js --port 3000 --server https://beamport-relay.onrender.com
```

Koyeb's free tier can run the same service from [`server/Dockerfile`](server/Dockerfile).

## Deploy the landing page

The site is [`web/`](web): `index.html`, `style.css`, and `app.js`, with Tailwind loaded from the CDN. There is no build step.

### Vercel

1. Import the GitHub repo.
2. Set **Root Directory** to `web`. Framework preset **Other**. Leave the build command empty.
3. Deploy, then put your Render URL in the page's **Relay URL** field.

### GitHub Pages

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) publishes the `web` folder:
1. Open **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
2. Push to `main` (or run the **Deploy web to GitHub Pages** workflow).

## Limits

In-memory guards so a free 512 MB instance stays up:

- 10 MB request and response bodies (2 MB max body size for HTML/CSS/JS rewriting)
- 300 HTTP requests per minute per IP, 30 new WebSocket registrations per minute per IP
- 5 failed passcode attempts per 5 minutes → 15-minute lockout per IP per tunnel
- 200 tunnels total, 8 per IP, 64 in-flight HTTP requests globally (16 per tunnel), 16 proxied WebSockets per tunnel
- 30 second buffered upstream timeout (`504 Gateway Timeout`), 10 minute idle timeout for SSE streams
- 24 hour maximum `--expires` duration

Without `--token`, tunnel ids are unlisted public URLs. Use `--token` and `--expires` (plus `--read-only` when appropriate) when sharing a showcase with judges or reviewers.

## Layout

```
server/
  src/index.js   Express + ws relay (HTTP, SSE, WS, auth, expiry, pause, read-only)
  src/rewrite.js HTML/CSS/JS path rewriter, browser bridge, Demo Mode badge
  src/pages.js   Friendly status pages & POST passcode gate
  Dockerfile     Container image for Koyeb / Render
cli/
  bin/beamport.js  Main CLI (streaming, WS forwarding, hotkeys, reconnects)
  lib/qr.js        Zero-dependency ISO/IEC 18004 terminal QR generator
  lib/inspector.js Built-in local request inspector (localhost:4040)
  lib/ports.js     Auto-detect running local dev servers
  lib/clipboard.js Cross-platform clipboard copy & browser opener
  lib/duration.js  Duration parser & formatter (--expires)
web/               Static landing page & command builder
render.yaml        Blueprint for Render
```
