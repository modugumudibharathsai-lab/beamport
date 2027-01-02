#!/usr/bin/env bash
# BeamPort quick-start — Mac / Linux
# Usage:
#   bash start.sh                          # auto-detect port, public relay
#   bash start.sh --port 3000              # explicit port
#   bash start.sh --subdomain myapp        # fixed tunnel name
#   bash start.sh --port 3000 --subdomain myapp --server wss://your-relay.onrender.com
#
# On first run it installs dependencies automatically.
# The relay runs in the background; this script drives the CLI in the foreground.
# Press Ctrl+C to close the tunnel and stop the relay.

set -e

RELAY="wss://beamport-relay.onrender.com"
REPO_ROOT="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$REPO_ROOT/server"
CLI_DIR="$REPO_ROOT/cli"

# ── colours ────────────────────────────────────────────────────────────────
if [ -t 1 ]; then
  B='\033[1m'; R='\033[0m'; G='\033[32m'; Y='\033[33m'; C='\033[36m'; D='\033[2m'
else
  B=''; R=''; G=''; Y=''; C=''; D=''
fi

echo ""
echo -e "  ${B}BeamPort${R}  quick-start"
echo ""

# ── check node ─────────────────────────────────────────────────────────────
if ! command -v node &>/dev/null; then
  echo -e "  ${Y}Node.js is not installed.${R}"
  echo "  Download it from https://nodejs.org (LTS) and re-run this script."
  exit 1
fi

NODE_VER=$(node -e "process.exit(Number(process.versions.node.split('.')[0]) < 18 ? 1 : 0)" 2>/dev/null && echo ok || echo old)
if [ "$NODE_VER" = "old" ]; then
  echo -e "  ${Y}Node.js 18 or newer is required. Please update from https://nodejs.org${R}"
  exit 1
fi

# ── install server deps if needed ──────────────────────────────────────────
if [ ! -d "$SERVER_DIR/node_modules" ]; then
  echo -e "  ${D}Installing relay dependencies…${R}"
  (cd "$SERVER_DIR" && npm install --silent)
fi

# ── install cli deps if needed ─────────────────────────────────────────────
if [ ! -d "$CLI_DIR/node_modules" ]; then
  echo -e "  ${D}Installing CLI dependencies…${R}"
  (cd "$CLI_DIR" && npm install --silent)
fi

# ── start relay in background ──────────────────────────────────────────────
RELAY_PID=""
cleanup() {
  echo ""
  echo -e "  ${D}Closing tunnel…${R}"
  if [ -n "$RELAY_PID" ] && kill -0 "$RELAY_PID" 2>/dev/null; then
    kill "$RELAY_PID" 2>/dev/null
  fi
  exit 0
}
trap cleanup INT TERM

# Check if a relay is already reachable (public or local)
RELAY_OK=0
if curl -sf --max-time 4 "https://beamport-relay.onrender.com/health" | grep -q '"ok"' 2>/dev/null; then
  RELAY_OK=1
  echo -e "  ${G}Using public relay${R}  $RELAY"
else
  # Fall back to local relay
  RELAY="ws://localhost:4000"
  echo -e "  ${D}Public relay unreachable, starting local relay on port 4000…${R}"
  (cd "$SERVER_DIR" && node src/index.js &)
  RELAY_PID=$!
  # Wait up to 6 seconds for it to come up
  for i in $(seq 1 12); do
    sleep 0.5
    if curl -sf --max-time 1 "http://localhost:4000/health" | grep -q '"ok"' 2>/dev/null; then
      RELAY_OK=1
      echo -e "  ${G}Local relay ready${R}  http://localhost:4000"
      break
    fi
  done
  if [ "$RELAY_OK" -eq 0 ]; then
    echo -e "  ${Y}Could not start relay. Check that port 4000 is free and try again.${R}"
    exit 1
  fi
fi

echo ""

# ── run the CLI (foreground) ────────────────────────────────────────────────
node "$CLI_DIR/bin/beamport.js" --server "$RELAY" "$@"

cleanup
