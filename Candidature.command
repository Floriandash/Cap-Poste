#!/bin/bash
# macOS : double-cliquez sur ce fichier pour ouvrir Candidature. Laissez la fenêtre ouverte pendant l'utilisation.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js n'est pas installé : installez-le depuis https://nodejs.org puis double-cliquez à nouveau."
  open "https://nodejs.org/fr/download"
  read -r -p "Appuyez sur Entrée pour fermer."
  exit 1
fi
exec node src/launcher/start.js
