/** Journal en phrases : ce que l'outil a fait, dit simplement. Une action technique (lecture d'une page, cache…) reste dans le détail. */
const SENTENCES = {
  'resume.import': 'CV ajouté', 'profile.build': 'Profil mis à jour d’après vos CV', 'profile.ai': 'Profil relu par l’IA',
  'daily.start': 'Recherche quotidienne lancée', 'daily.end': 'Recherche quotidienne terminée', 'daily.crash': 'Recherche quotidienne interrompue', 'daily.skip': 'Recherche quotidienne sautée', 'daily.summary': 'Résumé du jour préparé',
  'search.run': 'Recherche d’offres', 'search.cancel': 'Recherche arrêtée', 'offer.new': 'Nouvelle offre', 'intake': 'Offre ajoutée par lien', 'spontaneous.create': 'Candidature spontanée créée',
  'offers.verify': 'Annonces vérifiées', 'offers.clean': 'Liste d’offres nettoyée', 'enrich.done': 'Annonces complétées', 'browser.read': 'Site lu dans votre navigateur',
  'prepare': 'Candidature préparée', 'letter.generate': 'Lettre écrite', 'cv.review': 'CV analysé', 'interview.prep': 'Préparation d’entretien écrite', 'recipient.set': 'Destinataire choisi', 'draft.create': 'Brouillon créé', 'draft.update': 'Brouillon modifié',
  'send.validate': 'Candidature validée par vous', 'send.cancel': 'Envoi annulé', 'send.fail': 'Envoi impossible', 'send.uncertain': 'Envoi à vérifier', 'send.trial': 'Mode essai activé', 'send.trial-off': 'Mode essai désactivé',
  'apply.sent': 'Candidature envoyée', 'apply.send': 'Candidature envoyée', 'apply.simulate': 'Envoi simulé (mode essai)', 'application.external': 'Candidature faite sur un site, notée',
  'inbox.check': 'E-mails lus', 'mail.sync': 'E-mails lus', 'reply.prepare': 'Réponse préparée', 'reply.draft': 'Brouillon de réponse créé', 'compte.supprime': 'Compte e-mail retiré',
  'pack.export': 'Dossier exporté', 'export.all': 'Candidatures exportées', 'data.erase': 'Données effacées', 'update.run': 'Mise à jour', 'health.check': 'Connexions vérifiées',
  'settings.save': 'Réglages enregistrés', 'config.save': 'Réglages enregistrés', 'schedule.install': 'Recherche quotidienne programmée', 'schedule.remove': 'Recherche quotidienne retirée',
  'experimental.auto-on': 'Envoi sans relecture activé', 'experimental.auto-off': 'Envoi sans relecture désactivé', 'careers.add': 'Page carrière suivie', 'feed.add': 'Flux ajouté', 'api.connect': 'Site d’emploi connecté',
};

/** @returns {{what: string, on: string|null, failed: boolean}|null} null : action technique, visible seulement dans le détail. */
export function logSentence(r) {
  const what = SENTENCES[r.action];
  return what ? { what, on: r.offer || null, failed: Boolean(r.error) } : null;
}

/** Lignes du journal regroupées par jour ; deux lignes identiques à la même minute n'en font qu'une. */
export function journalDays(rows, limit = 60) {
  const days = new Map();
  let seen = null;
  let n = 0;
  for (const r of rows) {
    const s = logSentence(r);
    if (!s || n >= limit) continue;
    const key = `${r.ts.slice(0, 16)}|${s.what}|${s.on}|${s.failed}`;
    if (key === seen) continue;
    seen = key;
    n += 1;
    const day = r.ts.slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ ...s, ts: r.ts });
  }
  return [...days];
}
