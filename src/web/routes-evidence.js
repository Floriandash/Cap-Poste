/** Routes de « Mes réalisations » (banque de preuves). Écritures par src/evidence/bank.js. */
import { nb } from '../util/accord.js';
import { listEvidence, profileCounts, syncEvidence, addEvidence, removeEvidence, restoreEvidence, EvidenceError } from '../evidence/bank.js';
import { evidencePage } from './views-evidence.js';

export function registerEvidenceRoutes(app, { ctx, db, csrf, send, back, wrap, flash }) {
  const action = (fn) => wrap((req, res) => {
    try {
      back(res, '/profil-candidature', fn(req) ?? 'Enregistré.');
    } catch (e) {
      if (!(e instanceof EvidenceError)) throw e;
      back(res, '/profil-candidature', e.message, true);
    }
  });
  app.get('/profil-candidature', (req, res) => {
    // première visite : la banque est remplie depuis l'existant (CV, informations pour les lettres, portfolio)
    if (!db.prepare('SELECT 1 FROM evidence LIMIT 1').get()) { try { syncEvidence(ctx); } catch { /* profil absent : page vide */ } }
    const all = listEvidence(db, { all: true });
    const counts = profileCounts(db);
    send(res, evidencePage({ items: all.filter((e) => e.active), hidden: all.filter((e) => !e.active), counts, csrf, ...flash(req) }));
  });
  app.post('/profil-candidature/synchroniser', action(() => {
    const s = syncEvidence(ctx);
    return nb`Mise à jour : ${s.added} ajoutée(s), ${s.updated} modifiée(s), ${s.retired} mise(s) de côté. Vos saisies ne sont jamais touchées.`;
  }));
  app.post('/profil-candidature/ajouter', action((req) => { addEvidence(db, req.body ?? {}); return 'Réalisation ajoutée.'; }));
  app.post('/profil-candidature/:id/retirer', action((req) => { removeEvidence(db, Number(req.params.id)); return 'Retirée : elle ne sera plus utilisée.'; }));
  app.post('/profil-candidature/:id/remettre', action((req) => { restoreEvidence(db, Number(req.params.id)); return 'Réalisation remise.'; }));
}
