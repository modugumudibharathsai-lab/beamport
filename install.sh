#!/usr/bin/env bash
# BeamPort single-command installer + launcher
# Mac / Linux:
#   curl -fsSL https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.sh | bash -s -- --port 3000
#   curl -fsSL https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.sh | bash -s -- --port 3000 --subdomain myapp

set -e

REPO="https://github.com/modugumudibharathsai-lab/beamport.git"
DIR="$HOME/.beamport"

# ── colours ────────────────────────────────────────────────────────────────
if [ -t 1 ]; then
  B='\033[1m'; R='\033[0m'; G='\033[32m'; Y='\033[33m'; D='\033[2m'
else
  B=''; R=''; G=''; Y=''; D=''
fi

echo ""
echo -e "  ${B}BeamPort${R}"
echo ""

# ── check node ─────────────────────────────────────────────────────────────
if ! command -v node &>/dev/null; then
  echo -e "  ${Y}Node.js is not installed.${R}"
  echo "  Download it from https://nodejs.org (LTS) then run this command again."
  exit 1
fi

# ── clone or update ────────────────────────────────────────────────────────
if [ -d "$DIR/.git" ]; then
  echo -e "  ${D}Updating BeamPort…${R}"
  git -C "$DIR" pull --ff-only -q
else
  echo -e "  ${D}Installing BeamPort into $DIR…${R}"
  git clone -q "$REPO" "$DIR"
fi

# ── hand off to start.sh ───────────────────────────────────────────────────
exec bash "$DIR/start.sh" "$@"
