/** Routes : entreprises sans annonce (candidatures spontanées), bon interlocuteur, aperçu ATS. Aucun envoi ici. */
import { adContacts, readSiteContacts, ContactError } from '../contacts.js';
import * as C from '../companies.js';
import * as A from '../applications.js';
import { addContact, listContacts, OrganisationError } from '../organisation.js';
import { atsReport } from '../documents/ats-view.js';
import { ACTIVE_RESUME_SQL, safeJson } from '../db/jobs.js';
import { loadProfile } from '../profile/build.js';
import { isSpontaneous } from '../sources/labels.js';
import { roleOf } from '../documents/letter.js';
import { resolveHome } from '../util/geo.js';
import { marketPage, contactPage, atsPage } from './views-entreprises.js';

export function registerEntreprisesRoutes(app, { ctx, db, config, csrf, send, back, wrap, flash, idOf }) {
  const net = () => (ctx.companiesDeps?.fetchImpl ? { fetchImpl: ctx.companiesDeps.fetchImpl } : {});
  const policy = () => config.search?.location ?? {};
  const targets = () => (config.search?.targets ?? []).filter((t) => t.enabled !== false).map((t) => t.label ?? t.id);
  const known = (e) => e instanceof C.CompaniesError || e instanceof ContactError || e instanceof OrganisationError;
  const zoneText = () => {
    const p = policy();
    if (p.departments?.length) return `Zone : départements ${p.departments.join(', ')}.`;
    const home = resolveHome(p);
    return home ? `Zone : ${home.name}${p.maxDistanceKm != null ? `, ${p.maxDistanceKm} km autour` : ''}.` : 'Zone : à indiquer.';
  };

  app.get('/marche-cache', wrap(async (req, res) => {
    const role = String(req.query.poste ?? '').trim().slice(0, 120) || targets()[0] || '';
    const picked = [].concat(req.query.secteur ?? []).map(String).filter((id) => C.SECTORS.some((s) => s.id === id));
    const go = req.query.go === '1';
    const sectors = picked.length || go ? picked : C.defaultSectors(role);
    const size = C.SIZES.some((s) => s.id === req.query.taille) ? String(req.query.taille) : 'toutes';
    const page = Math.min(400, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
    const pageHref = (n) => `/marche-cache?${new URLSearchParams([['go', '1'], ...sectors.map((s) => ['secteur', s]), ['poste', role], ['taille', size], ['page', String(n)]])}`;
    const view = { sectors, size, role, targets: targets(), zone: zoneText(), pageHref, csrf, ...flash(req) };
    if (!go) return send(res, marketPage(view));
    try {
      const result = await C.searchCompanies({ sectors, size, policy: policy(), page }, net());
      send(res, marketPage({ ...view, result, known: C.knownCompanies(db, result.items.map((c) => c.name)) }));
    } catch (e) {
      if (!known(e)) throw e;
      send(res, marketPage({ ...view, msg: e.message, err: true }));
    }
  }));

  app.post('/marche-cache/preparer', wrap(async (req, res) => {
    try {
      const company = await C.companyBySiren(String(req.body?.siren ?? ''), { policy: policy() }, net());
      const r = C.createSpontaneous(ctx, company, { role: req.body?.poste });
      if (!r.jobId) throw new C.CompaniesError('Le dossier n’a pas pu être créé. Réessayez.');
      if (!r.duplicate) A.setStatus(ctx, r.jobId, 'REVIEW', { note: 'candidature spontanée' });
      back(res, `/offer/${r.jobId}`, r.duplicate ? 'Vous aviez déjà ce dossier ou cette offre : le voici.' : 'Dossier créé. Trouvez votre interlocuteur, puis préparez la candidature.');
    } catch (e) {
      if (!known(e)) throw e;
      back(res, '/marche-cache', e.message, true);
    }
  }));

  const contactUrl = (id) => `/offer/${id}/interlocuteur`;
  app.get('/offer/:id/interlocuteur', wrap(async (req, res) => {
    const full = A.getFull(db, idOf(req));
    if (!full) return res.status(404).send('Offre introuvable');
    const { offer, app: a } = full;
    const view = { offer, app: a, role: roleOf(offer.title), contacts: listContacts(db, a.id), ad: adContacts(offer), site: String(req.query.site ?? a.company_site ?? '').slice(0, 200), csrf, ...flash(req) };
    const saved = offer.rawMeta?.entreprise?.siren;
    try {
      const company = saved && req.query.chercher !== '1' ? await C.companyBySiren(saved, { policy: policy() }, net()) : null;
      const candidates = !company && req.query.chercher === '1' ? await C.lookupCompany(offer.company, { location: offer.location, insee: offer.insee, policy: policy() }, net()) : null;
      const found = req.query.site ? await readSiteContacts(req.query.site, net()) : null;
      send(res, contactPage({ ...view, company, candidates, found }));
    } catch (e) {
      if (!known(e)) throw e;
      send(res, contactPage({ ...view, msg: e.message, err: true }));
    }
  }));
  const act = (fn) => wrap(async (req, res) => {
    const id = idOf(req);
    try {
      const full = A.getFull(db, id);
      if (!full) return res.status(404).send('Offre introuvable');
      back(res, contactUrl(id), await fn(req, full));
    } catch (e) {
      if (!known(e)) throw e;
      back(res, contactUrl(id), e.message, true);
    }
  });
  app.post('/offer/:id/interlocuteur/entreprise', act(async (req, { offer }) => {
    const c = await C.companyBySiren(String(req.body?.siren ?? ''), { policy: policy() }, net());
    C.linkCompany(db, offer.id, c);
    return `${c.name} : entreprise enregistrée.`;
  }));
  app.post('/offer/:id/interlocuteur/contact', act((req, { app: a }) => {
    addContact(db, a.id, Object.fromEntries(['name', 'role', 'email', 'phone'].map((k) => [k, String(req.body?.[k] ?? '')])));
    return 'Contact ajouté.';
  }));
  app.post('/offer/:id/interlocuteur/adresse', act((req, { offer }) => {
    C.setRecipient(ctx, offer.id, req.body?.email);
    return req.body?.email ? 'Adresse enregistrée.' : 'Adresse retirée.';
  }));

  app.get('/offer/:id/ats', (req, res) => {
    const full = A.getFull(db, idOf(req));
    if (!full) return res.status(404).send('Offre introuvable');
    const resumes = db.prepare(`SELECT id, label, text, analysis FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all().map((r) => ({ ...r, a: safeJson(r.analysis, {}) }));
    const pick = (id) => resumes.find((r) => r.id === Number(id));
    const resume = pick(req.query.cv) ?? pick(full.app.cv_resume_id) ?? resumes[0] ?? null;
    const spontaneous = isSpontaneous(full.offer);
    const report = resume ? atsReport({ resume, offer: spontaneous ? null : full.offer, profile: loadProfile(db), others: resumes }) : null;
    send(res, atsPage({ offer: full.offer, resume, resumes, report, spontaneous, csrf, ...flash(req) }));
  });
}
