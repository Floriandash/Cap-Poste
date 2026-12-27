#!/usr/bin/env bash
# Installation en une commande (macOS / Linux) : ./install.sh
# Équivalent : npm install && npm run setup
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js 22+ est requis : https://nodejs.org"; exit 1; }
npm install --no-audit --no-fund
npm run setup
