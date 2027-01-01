/** Adresse d'une page de l'application : un seul « / » au début, ni « \ » ni caractère de contrôle (sinon un autre site). */
export const isLocalUrl = (u) => /^\/(?![/\\])[^\\\x00-\x1f]*$/.test(String(u));

/**
 * Toute redirection construite à partir d'une demande passe par ici : jamais vers un autre site.
 * Le « /. » fixe en tête garantit un chemin de l'application quelle que soit la suite (le navigateur l'efface), et c'est
 * la forme que l'analyse de sécurité (CodeQL) sait vérifier : elle ne reconnaît pas une fonction de contrôle.
 */
export function redirectLocal(res, url, status = 302) {
  if (!isLocalUrl(url)) return res.redirect(status, '/');
  res.redirect(status, `/.${url}`);
}
