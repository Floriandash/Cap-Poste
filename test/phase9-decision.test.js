import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { computePriority, channelOf, estimateMinutes, nextAction, matchBand, PRIORITY_WEIGHTS } from '../src/priority.js';
import { recommendLetterMode, effectiveLetterMode } from '../src/documents/letter-mode.js';
import { generateLetter, templateLetter, assembleLetter, validateLetter } from '../src/documents/letter.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { buildBrief, recruiterMessage } from '../src/brief.js';
import { buildDashboard } from '../src/dashboard.js';
import { saveOffer, hydrate } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { prepareApplication, approve, updateDraft, markApplied, setStatus, takeSnapshot } from '../src/applications.js';
import { attachEvidence, loadPortfolio, checkProfileConsistency, evidenceFor } from '../src/profile/evidence.js';
import { loadProfile } from '../src/profile/build.js';
import { sendApplication as sendRaw, QUEUE_SEND } from '../src/apply.js';
const sendApplication = (ctx, id, o = {}) => sendRaw(ctx, id, { via: QUEUE_SEND, ...o });
import { createMailer } from '../src/mail/index.js';
import { buildConfig } from '../src/config.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { seededCtx, offerBase, tmpDir, withLetterModel } from './helpers.js';

const NOW = new Date('2026-10-07T09:00:00Z');
const cfg = buildConfig({});
const mkApp = (o = {}) => ({ job_id: 1, status: 'REVIEW', match_score: 85, cv_resume_id: 1, cv_used: 'CV_ATS', cover_letter: null, letter_mode: null, cv_variant: 'original', applied_at: null, ...o });
const mkOffer = (o = {}) => ({ id: 1, title: 'Chargé de communication interne', company: 'Acme', location: '92 - SURESNES', contract_type: 'CDI', description: 'x'.repeat(500), salary: '40k€', experience: '3 ans', published_at: '2026-10-07T07:00:00Z', ...o });

test('priorité : pondérations, bornes et déterminisme', () => {
  assert.equal(Math.round(Object.values(PRIORITY_WEIGHTS).reduce((a, b) => a + b, 0) * 100), 100);
  const a = computePriority({ offer: mkOffer(), app: mkApp(), config: cfg, now: NOW });
  const b = computePriority({ offer: mkOffer(), app: mkApp(), config: cfg, now: NOW });
  assert.deepEqual(a, b, 'mêmes entrées → même résultat');
  assert.ok(a.score >= 0 && a.score <= 100);
  assert.match(a.explanation, /Priorité \d+\/100/);
});

test('priorité ≠ match : même match, priorité différente selon fraîcheur, canal et effort', () => {
  const base = { app: mkApp(), config: cfg, now: NOW };
  const fresh = computePriority({ ...base, offer: mkOffer({ contact_email: 'rh@a.fr' }) });
  const old = computePriority({ ...base, offer: mkOffer({ contact_email: 'rh@a.fr', published_at: '2026-08-01T00:00:00Z' }) });
  const portal = computePriority({ ...base, offer: mkOffer({ apply_url: 'https://x/apply' }) });
  const none = computePriority({ ...base, offer: mkOffer({ url: null }) });
  assert.ok(fresh.score > old.score, 'une offre fraîche passe devant une offre ancienne');
  assert.ok(fresh.score > portal.score, 'e-mail > portail');
  assert.ok(portal.score > none.score, 'portail > aucun canal');
  assert.equal(fresh.factors.match.score, old.factors.match.score, 'le match est identique');
  const hi = computePriority({ ...base, app: mkApp({ match_score: 95 }), offer: mkOffer({ published_at: '2026-06-01T00:00:00Z', contact_email: 'a@b.fr' }) });
  const lo = computePriority({ ...base, app: mkApp({ match_score: 80 }), offer: mkOffer({ contact_email: 'a@b.fr' }) });
  assert.ok(lo.score > hi.score - 25 && hi.factors.match.score > lo.factors.match.score);
});

test('priorité : concurrence prise en compte seulement si la source la fournit (poids renormalisés)', () => {
  const base = { app: mkApp(), config: cfg, now: NOW };
  const unknown = computePriority({ ...base, offer: mkOffer() });
  assert.equal(unknown.factors.competition.known, false);
  const w = Object.entries(unknown.factors).filter(([, f]) => f.known).reduce((n, [, f]) => n + f.weight, 0);
  const manual = Object.values(unknown.factors).filter((f) => f.known).reduce((n, f) => n + f.weight * f.score, 0) / w;
  assert.equal(unknown.score, Math.round(manual), 'score = moyenne pondérée des seuls facteurs connus');
  const known = computePriority({ ...base, offer: mkOffer({ rawMeta: { offresManqueCandidats: true } }) });
  assert.equal(known.factors.competition.known, true);
  assert.ok(known.score >= unknown.score);
});

test('priorité : offre écartée ≈ nulle ; bandes de correspondance', () => {
  assert.ok(computePriority({ offer: mkOffer(), app: mkApp({ status: 'CLOSED' }), config: cfg, now: NOW }).score <= 10);
  assert.deepEqual([95, 85, 75, 65, 40].map((s) => matchBand(s).key), ['excellent', 'tres-bonne', 'bonne', 'moyenne', 'faible']);
  assert.equal(matchBand(92).label, 'EXCELLENTE CORRESPONDANCE');
});

test('canal et temps estimé : l’effort restant diminue avec l’avancement', () => {
  assert.equal(channelOf({ contact_email: 'a@b.fr' }).key, 'email');
  assert.equal(channelOf({ apply_url: 'https://x' }).key, 'portal');
  assert.equal(channelOf({}).key, 'other');
  const offer = mkOffer({ contact_email: 'a@b.fr' });
  const ch = channelOf(offer);
  const m = (app, mode) => estimateMinutes({ app, offer, channel: ch, letter: { mode } }).minutes;
  const review = m(mkApp(), 'short');
  const ready = m(mkApp({ status: 'READY', cover_letter: 'x' }), 'short');
  const approved = m(mkApp({ status: 'APPROVED', cover_letter: 'x' }), 'short');
  assert.ok(review > ready && ready >= approved, `${review} > ${ready} >= ${approved}`);
  assert.ok(m(mkApp(), 'full') > m(mkApp(), 'short') && m(mkApp(), 'short') > m(mkApp(), 'none'));
  assert.equal(m(mkApp({ status: 'APPLIED' }), 'short'), 0);
  assert.ok([review, ready].every((x) => x % 5 === 0), 'arrondi à 5 min');
});

test('prochaine action selon le statut', () => {
  const n = (status, extra) => nextAction(mkApp({ status, ...extra }), { channel: { key: 'email' }, ageSinceApplied: extra?.age ?? null }).key;
  assert.deepEqual(['REVIEW', 'READY', 'APPROVED', 'INTERVIEW', 'OFFER'].map((s) => n(s)), ['prepare', 'review', 'apply', 'interview', 'offer']);
  assert.equal(n('APPLIED', { age: 9 }), 'followup');
  assert.equal(n('APPLIED', { age: 2 }), 'wait');
});

test('mode de lettre : recommandation déterministe et choix du candidat prioritaire', () => {
  const r = (description, score = 85) => recommendLetterMode({ title: 'Chargé de com', description }, score).mode;
  assert.equal(r('Postulez sans lettre de motivation, CV uniquement.'), 'none');
  assert.equal(r('Merci de joindre votre CV et lettre de motivation.', 85), 'full');
  assert.equal(r('Merci de joindre votre CV et lettre de motivation.', 70), 'full');
  assert.equal(r('Lettre de motivation facultative.'), 'full');
  assert.equal(r('Rien de spécial.'), 'full', 'une lettre et un message court pour chaque offre');
  const offer = { title: 't', description: 'sans lettre' };
  assert.equal(effectiveLetterMode({ letter_mode: null }, offer).mode, 'none');
  assert.equal(effectiveLetterMode({ letter_mode: 'short' }, { title: 't', description: 'x' }).mode, 'full', 'plus de choix de longueur : une lettre');
});

test('lettre courte : plus brève, valide, mêmes garde-fous ; consignes IA adaptées', async () => {
  const ctx = await seededCtx();
  const o = { ...offerBase(), company: 'Groupe Test' };
  const full = assembleLetter(templateLetter({ offer: o, profile: ctx.profile, mode: 'full' }), ctx.profile);
  const short = assembleLetter(templateLetter({ offer: o, profile: ctx.profile, mode: 'short' }), ctx.profile);
  const wc = (t) => t.split(/\s+/).length;
  assert.ok(wc(short) < wc(full));
  assert.deepEqual(validateLetter(short, { offer: o, profile: ctx.profile, mode: 'short' }), []);
  assert.match(short, /Groupe Test/);
  let system = '';
  const llm = { available: true, model: 'f', json: async ({ system: s }) => { system = s; return { paragraphs: ['Votre annonce de Chargé de communication interne chez Groupe Test met en avant la communication interne, les newsletters et les événements internes, ainsi que WordPress et Canva : ce sont des sujets que je pratique au quotidien dans mes postes.', 'Chez Association Démo (2022–2023), rédaction de la lettre interne mensuelle auprès de 300 agents. Je reste disponible pour en échanger avec vous quand cela vous convient.'] }; } };
  const r = await generateLetter({ offer: o, profile: ctx.profile, llm, mode: 'short' });
  assert.match(system, /MESSAGE DE MOTIVATION COURT/);
  assert.equal(r.by, 'ai', `${r.fallbackReason} | ${r.issues.join('|')}`);
});

async function readyCtx(env = {}) {
  const ctx = await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org', ...env } });
  return ctx;
}
let n = 0;
const add = (ctx, o = {}) => (saveOffer(ctx.db, offerBase({ company: `Société ${++n}`, url: `https://t/${n}`, sourceId: `s${n}`, ...o })), ctx.db.prepare('SELECT MAX(id) id FROM job_offers').get().id);

test('mode « aucune lettre » : e-mail seul, approbation et envoi sans lettre', async () => {
  const base = await readyCtx();
  const config = buildConfig({ DATA_DIR: base.dir, NOTIFY_EMAIL: 'moi@example.org' }); // transport « file » : simulation, rien ne part
  const mailer = createMailer(config);
  const ctx = { ...base, config, mailer };
  const id = add(ctx, { contactEmail: 'rh@x.fr', description: 'Communication interne, newsletters. Envoyez votre CV uniquement, sans lettre de motivation.' });
  await scorePending(ctx, {});
  await prepareApplication(ctx, id, { prepareDocuments });
  const a = ctx.db.prepare('SELECT * FROM applications WHERE job_id = ?').get(id);
  assert.equal(a.cover_letter, null);
  assert.doesNotMatch(a.email_body, /lettre de motivation/);
  assert.match(a.email_body, /ci-joint mon CV/);
  assert.deepEqual(await prepareDocuments(ctx, id), { skipped: true }, 'ne régénère pas un e-mail existant');
  approve({ ...ctx, requireLetter: true }, id);
  await sendApplication(ctx, id);
  const eml = fs.readdirSync(config.outboxDir).filter((f) => f.endsWith('.eml'));
  assert.equal(eml.length, 1, 'un seul message simulé dans data/outbox');
  assert.match(fs.readFileSync(path.join(config.outboxDir, eml[0]), 'utf8'), /CV - Jeanne Exemple\.pdf/);
});

test('brief : limites (3 / 3 / 3-5), preuves, aucune compétence non confirmée mise en avant', async () => {
  const ctx = await readyCtx();
  const id = add(ctx, { description: 'Communication interne, newsletters, événements internes, WordPress, Canva. Maîtrise de Photoshop et InDesign. Anglais courant. 3 ans d’expérience.', location: '92 - SURESNES' });
  await scorePending(ctx, {});
  const b = buildBrief(ctx, id, { now: NOW });
  assert.ok(b.reasons.length >= 1 && b.reasons.length <= 3);
  assert.ok(b.highlights.length >= 1 && b.highlights.length <= 3);
  assert.ok(b.recruiterWants.length >= 3 && b.recruiterWants.length <= 5);
  const profile = loadProfile(ctx.db);
  const bullets = new Set(profile.experiences.flatMap((e) => e.bullets.map((x) => x.text)));
  for (const h of b.highlights) {
    assert.ok(h.proof.length >= 1, 'chaque élément a une source');
    if (h.kind === 'réalisation') assert.ok([...bullets].some((t) => h.text.endsWith(t)), 'texte repris tel quel du profil');
  }
  const text = JSON.stringify(b.highlights) + b.message.email;
  assert.doesNotMatch(text, /Photoshop|InDesign/, 'aucun outil absent des CV');
  assert.ok(b.vigilance.some((v) => /Photoshop|InDesign|Anglais/.test(v)));
  assert.equal(b.letter.mode, 'full');
  assert.equal(b.priority.channel.key, 'portal');
});

test('message recruteur : un fait vérifié, pas de formule générique, validé par le garde-fou', async () => {
  const ctx = await readyCtx();
  const offer = { ...offerBase(), company: 'Groupe Test' };
  const m = recruiterMessage({ offer, profile: ctx.profile });
  assert.deepEqual(m.issues, []);
  assert.match(m.email, /Groupe Test/);
  assert.ok(m.linkedin.length <= 300);
  assert.doesNotMatch(m.email, /je me permets|passionné|dynamique/i);
});

test('tableau de bord : 5 recommandations maximum, triées par priorité, filtre de match, actions en attente', async () => {
  const ctx = await readyCtx();
  const ids = [];
  for (let i = 0; i < 8; i++) ids.push(add(ctx, { title: 'Chargé de communication interne', contactEmail: i % 2 || i === 6 ? `rh${i}@x.fr` : undefined, location: i < 4 ? '92 - SURESNES' : '92 - COURBEVOIE', publishedAt: new Date(NOW - i * 3 * 86400_000).toISOString() }));
  const bad = add(ctx, { title: 'Comptable', description: 'compta' });
  await scorePending(ctx, {});
  ctx.db.prepare("UPDATE applications SET status='INTERVIEW' WHERE job_id = ?").run(ids[7]);
  ctx.db.prepare("UPDATE applications SET status='APPLIED', applied_at=? WHERE job_id = ?").run(new Date(NOW - 12 * 86400_000).toISOString(), ids[6]);
  const d = buildDashboard(ctx, { now: NOW, limit: 5, minScore: ctx.config.scoreReview });
  assert.equal(d.today.length, 5);
  const ps = d.today.map((x) => x.priority.score);
  assert.deepEqual(ps, [...ps].sort((a, b) => b - a), 'ordre décroissant de priorité');
  assert.ok(!d.today.some((x) => x.offer.id === bad), 'sous le seuil de revue : jamais recommandée');
  assert.deepEqual(d.pending.interviews.map((x) => x.offer.id), [ids[7]]);
  assert.deepEqual(d.pending.followUps.map((x) => x.offer.id), [ids[6]]);
  assert.ok(!d.today.some((x) => [ids[6], ids[7]].includes(x.offer.id)));
  assert.equal(d.today.length + d.next.length + d.moreCount, 6, 'reste actionnable = 8 − entretien − envoyée');
});

test('page Offres et page d’une offre : champs demandés, contenu hostile échappé', async () => {
  const ctx = await readyCtx();
  const id = add(ctx, { title: '<img src=x onerror=alert(1)>Chargé de communication', company: 'Évil<script>', contactEmail: 'rh@x.fr' });
  await scorePending(ctx, {});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const html = await (await fetch(srv.url + '/all')).text();
    assert.ok(!html.includes('<img src=x') && !html.includes('<script>'));
    const offerPage = (await Promise.all(['annonce', 'candidature', 'suivi'].map(async (o) => (await fetch(`${srv.url}/offer/${id}?onglet=${o}`)).text()))).join('');
    for (const t of ['Résumé pour postuler', 'Pourquoi cette offre est intéressante', 'Ce que je dois mettre en avant', 'Ce que le recruteur recherche', 'Points de vigilance', 'CV recommandé', 'Message recruteur', 'Détail de la priorité']) assert.ok(offerPage.includes(t), `manque « ${t} »`);
    const post = await fetch(`${srv.url}/offer/${id}/letter-mode`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, letter_mode: 'full' }) });
    assert.equal(post.status, 404, 'plus de choix de longueur');
  } finally { srv.server.close(); }
});

test('historique et instantanés : seules les vraies modifications sont tracées ; validé puis envoyé figés', async () => {
  const ctx = withLetterModel(await readyCtx());
  const id = add(ctx, { contactEmail: 'rh@x.fr' });
  await scorePending(ctx, {});
  await prepareApplication(ctx, id, { prepareDocuments });
  const app = () => ctx.db.prepare('SELECT * FROM applications WHERE job_id = ?').get(id);
  const revs = () => ctx.db.prepare('SELECT field, actor FROM application_revisions WHERE application_id = ?').all(app().id);
  assert.ok(revs().some((r) => r.field === 'cover_letter' && r.actor === 'agent'), 'génération tracée');
  const before = revs().length;
  updateDraft(ctx, id, { cover_letter: app().cover_letter });
  assert.equal(revs().length, before, 'texte identique : pas de révision');
  updateDraft(ctx, id, { cover_letter: 'Ma lettre validée.', email_subject: 'Objet validé' });
  assert.ok(revs().filter((r) => r.actor === 'candidat').length >= 2);
  approve({ ...ctx, requireLetter: true }, id);
  const snap = () => ctx.db.prepare('SELECT * FROM application_snapshots WHERE application_id = ? ORDER BY id').all(app().id);
  assert.equal(snap().length, 1);
  assert.equal(snap()[0].kind, 'approved');
  assert.equal(snap()[0].cover_letter, 'Ma lettre validée.');
  assert.equal(snap()[0].cv_sha256, ctx.db.prepare('SELECT sha256 FROM resumes WHERE id = ?').get(app().cv_resume_id).sha256);
  updateDraft(ctx, id, { cover_letter: 'Modifiée après coup.' });
  assert.equal(app().status, 'READY');
  assert.equal(snap()[0].cover_letter, 'Ma lettre validée.', 'l’instantané validé ne change jamais');
  approve({ ...ctx, requireLetter: true }, id);
  markApplied(ctx, id, {});
  const kinds = snap().map((s) => s.kind);
  assert.deepEqual(kinds, ['approved', 'approved', 'sent']);
  assert.equal(snap()[2].cover_letter, 'Modifiée après coup.');
});

test('profil evidence-based : chaque réalisation et compétence a une source ; incohérences détectées', async () => {
  const ctx = await readyCtx();
  const resumes = ctx.db.prepare('SELECT id, label, text FROM resumes').all();
  const p = ctx.profile;
  assert.equal(p.schema_version, 2);
  for (const e of p.experiences) for (const b of e.bullets) assert.ok(b.evidence.cv.length >= 1 && b.evidence.status === 'verified');
  for (const s of p.skills.detected) assert.ok(s.status === 'verified' && s.evidence.length >= 1 && s.snippet);
  assert.deepEqual(checkProfileConsistency(p, resumes), { ok: true, issues: [] });
  const ev = evidenceFor(p, 'canva');
  assert.ok(ev.cv.length >= 1 && /Canva/i.test(ev.snippet));
  const bad = structuredClone(p);
  bad.experiences[0].bullets.push({ id: 'x1', text: 'A dirigé une équipe de 40 personnes', evidence: { status: 'unverified', cv: [] } });
  bad.skills.detected.push({ id: 'photoshop', label: 'Adobe Photoshop', kind: 'tool', status: 'unverified', evidence: [] });
  bad.skills.user_stated_unconfirmed = [{ id: 'photoshop', label: 'Adobe Photoshop' }];
  const r = checkProfileConsistency(bad, resumes);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => /réalisation sans source/.test(i)));
  assert.ok(r.issues.some((i) => /compétence sans preuve/.test(i)));
  assert.ok(r.issues.some((i) => /à la fois détectée et « non confirmée »/.test(i)));
});

test('profil : un profil enregistré sans preuves (v1) est enrichi à la lecture ; le portfolio est validé', async () => {
  const ctx = await readyCtx();
  const raw = JSON.parse(ctx.db.prepare('SELECT data FROM candidate_profile').get().data);
  delete raw.schema_version;
  for (const e of raw.experiences) for (const b of e.bullets) delete b.evidence;
  ctx.db.prepare('UPDATE candidate_profile SET data = ?').run(JSON.stringify(raw));
  const up = loadProfile(ctx.db);
  assert.equal(up.schema_version, 2);
  assert.ok(up.experiences[0].bullets[0].evidence.cv.length >= 1);
  const f = path.join(tmpDir(), 'portfolio.json');
  fs.writeFileSync(f, JSON.stringify([
    { title: 'Magazine interne', url: 'https://exemple.org/mag', skills: ['Canva', 'redaction', 'Inconnue'], year: 2023 },
    { title: 'Piège', url: 'javascript:alert(1)', skills: ['wordpress'] },
    { nope: true },
  ]));
  const pf = loadPortfolio(f);
  assert.equal(pf.items.length, 2);
  assert.deepEqual(pf.items[0].skills, ['canva', 'redaction']);
  assert.equal(pf.items[1].url, null, 'URL non http(s) refusée');
  assert.ok(pf.warnings.some((w) => /Inconnue/.test(w)) && pf.warnings.some((w) => /ignoré/.test(w)));
  const enriched = attachEvidence(ctx.profile, ctx.db.prepare('SELECT id, label, text FROM resumes').all(), pf.items);
  assert.deepEqual(evidenceFor(enriched, 'canva').portfolio.map((x) => x.title), ['Magazine interne']);
  assert.equal(checkProfileConsistency(enriched, ctx.db.prepare('SELECT id, label, text FROM resumes').all()).ok, true);
  assert.equal(loadPortfolio('/nope.json').items.length, 0);
});
