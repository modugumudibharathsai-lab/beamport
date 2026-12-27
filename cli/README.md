# beamport

Path-based localhost tunnel CLI built for showcasing local apps to judges and reviewers without deploying online.

## Usage

```bash
# Auto-detect your running local dev server
beamport

# Or specify options explicitly
beamport --port 3000 --subdomain my-demo --token judge2026 --expires 2h --read-only --badge "MyApp · Team 4" --server https://your-relay.example
```

## Features

- **Auto-detect ports** when `--port` is omitted (scans `3000`, `5173`, `8000`, `8080`, etc.)
- **Passcode lock** (`--token`) with brute-force protection on the relay and clean one-click share links
- **Auto-expiring links** (`--expires 30m`, `2h`, `1h30m`, `1d`)
- **Read-only mode** (`--read-only`) blocks `POST`/`PUT`/`PATCH`/`DELETE`
- **Pause/Resume (`p`)** shows judges a friendly auto-refreshing "Be right back" page
- **Demo Mode badge** (`--badge "Project · Presenter"`) adds a subtle dismissible corner tag
- **Terminal QR code** & **auto-copy share link** (zero extra dependencies)
- **Live local inspector** on `http://127.0.0.1:4040` with SSE updates, headers/body preview, visitor count, and **Replay**
- **SSE streaming & WebSocket forwarding** for AI demos, live chats, and real-time apps

## Publishing to npm

This package is configured for public npm publishing (`"files": ["bin", "lib", "README.md"]`).

```bash
cd cli
npm login
npm pack --dry-run   # verify included files
npm publish
```

After publishing, anyone can run `npx beamport --port 3000` without cloning the repository. If the package name `beamport` is already taken on npm, rename `"name"` in `package.json` (for example `@your-org/beamport`).
