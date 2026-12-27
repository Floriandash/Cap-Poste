#!/bin/sh
# Linux : ouvrez ce fichier avec « Exécuter » (ou « Exécuter dans un terminal »). Laissez la fenêtre ouverte.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js n'est pas installé : installez-le depuis https://nodejs.org puis relancez."
  xdg-open "https://nodejs.org/fr/download" >/dev/null 2>&1
  exit 1
fi
exec node src/launcher/start.js
