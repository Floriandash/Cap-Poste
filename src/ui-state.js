/** Préférences d'affichage de l'interface (colonnes, vues enregistrées) : table `state`, valeurs JSON. Local, mono-utilisateur. */
export function getUi(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM state WHERE key = ?').get(`ui:${key}`);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

export function setUi(db, key, value) {
  db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`ui:${key}`, JSON.stringify(value));
}
