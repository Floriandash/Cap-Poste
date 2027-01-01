/**
 * EXTENSION DE NAVIGATEUR (page « Expérimental ») : l'application donne à VOTRE navigateur, sur cet ordinateur, de quoi remplir un formulaire.
 *  - l'accès demande une clé propre à cette installation, écrite dans l'extension préparée dans data/extension ;
 *  - CV, lettre et message ne sont donnés que pour un dossier VALIDÉ dans « À valider » et non modifié depuis ;
 *  - l'extension ne clique jamais « Envoyer » ; LinkedIn et Indeed sont refusés.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkflowError, getFull } from '../applications.js';
import { attachmentsOf } from '../apply.js';
import { loadProfile } from '../profile/build.js';
import { fingerprintOf, getSetting, setSetting } from '../sending/queue.js';

const SRC = fileURLToPath(new URL('./extension/', import.meta.url));
export const extensionDir = (config) => path.join(config.dataDir, 'extension');
export const extensionReady = (config) => fs.existsSync(path.join(extensionDir(config), 'manifest.json'));
const FORBIDDEN = /(^|\.)(linkedin\.com|indeed\.[a-z.]+)$/i;

function extensionKey(db, { create = false } = {}) {
  let k = getSetting(db, 'extension_key');
  if (!k && create) setSetting(db, 'extension_key', (k = crypto.randomBytes(24).toString('hex')));
  return k;
}

/** Écrit (ou remet à jour) le dossier à charger dans le navigateur, avec sa clé. Renvoie son emplacement. */
export function prepareExtension(ctx, port) {
  const dir = extensionDir(ctx.config);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'config.js'), `const CANDIDATURE = ${JSON.stringify({ port, cle: extensionKey(ctx.db, { create: true }) })};\n`, { mode: 0o600 });
  return dir;
}

const fromExtension = (origin) => !origin || /^(chrome|moz)-extension:\/\//.test(origin);

/** L'application prouve à l'extension qu'elle détient la clé, avant que l'extension ne la lui envoie (sans jamais la dévoiler). */
export function proofFor(ctx, headers, nonce, port) {
  const key = extensionKey(ctx.db);
  if (!key || !fromExtension(headers.origin) || !/^[0-9a-f]{32}$/.test(nonce)) return null;
  return crypto.createHmac('sha256', key).update(`${nonce}:${port}`).digest('hex');
}

/** Clé exacte exigée, et jamais depuis une page web (un site ne peut pas interroger votre profil). */
export function allowedCaller(ctx, headers) {
  const origin = headers.origin;
  if (!fromExtension(origin)) return false;
  const want = Buffer.from(extensionKey(ctx.db) ?? '');
  const got = Buffer.from(String(headers['x-candidature-cle'] ?? ''));
  return want.length > 0 && want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** Prénom et nom pour les formulaires : ceux que vous avez indiqués, sinon ceux d'un nom complet sans ambiguïté (deux mots). */
export function formNames(db, profile) {
  try {
    const own = JSON.parse(getSetting(db, 'form_names', 'null'));
    if (own?.first && own?.last) return own;
  } catch { /* réglage illisible : ignoré */ }
  const w = String(profile?.identity?.full_name ?? '').trim().split(/\s+/).filter(Boolean);
  return w.length === 2 ? { first: w[0], last: w[1] } : { first: null, last: null };
}
export function saveFormNames(db, { first, last }) {
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!clean(first) || !clean(last)) throw new WorkflowError('Indiquez le prénom et le nom.');
  setSetting(db, 'form_names', JSON.stringify({ first: clean(first), last: clean(last) }));
}

const place = (u) => { try { const x = new URL(u); return { host: x.hostname.replace(/^www\./, ''), path: x.pathname.replace(/\/+$/, '') }; } catch { return null; } };
/** Même annonce : même site et même chemin, ou une page en dessous (« …/apply »). */
export function samePage(tab, offerUrl) {
  const a = place(tab);
  const b = place(offerUrl);
  return Boolean(a && b && a.host === b.host && b.path && (a.path === b.path || a.path.startsWith(`${b.path}/`)));
}
const refusal = (url) => (FORBIDDEN.test(place(url)?.host ?? '') ? 'LinkedIn et Indeed interdisent ce remplissage : complétez cette page à la main.' : null);

const validated = (ctx) => ctx.db.prepare(`SELECT q.job_id, q.fingerprint, j.title, j.company, j.url, j.apply_url FROM send_queue q JOIN job_offers j ON j.id = q.job_id JOIN applications a ON a.id = q.application_id
  WHERE q.status = 'manual' AND a.status = 'APPROVED' ORDER BY q.id DESC`).all();

export function extensionList(ctx, url) {
  const message = refusal(url);
  if (message) return { app: 'candidature', message };
  const rows = validated(ctx);
  return { app: 'candidature', dossiers: rows.map((r) => ({ id: r.job_id, label: `${r.title} · ${r.company ?? '?'}` })), choisi: rows.find((r) => samePage(url, r.url) || samePage(url, r.apply_url))?.job_id ?? null };
}

export async function extensionData(ctx, { id, url }) {
  const { db } = ctx;
  const message = refusal(url);
  if (message) return { app: 'candidature', message };
  const profile = loadProfile(db);
  if (!profile) return { app: 'candidature', message: 'Importez d’abord votre CV dans l’application.' };
  const { first, last } = formNames(db, profile);
  const p = profile.identity;
  const linkedin = db.prepare('SELECT text FROM resumes').all().map((r) => /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w%-]+/i.exec(r.text ?? '')?.[0]).find(Boolean) ?? null;
  const out = { app: 'candidature', firstName: first, lastName: last, fullName: p.full_name ?? null, email: p.email ?? null, phone: p.phone ?? null, city: p.city ?? null, linkedin };
  if (!id) return out;
  const row = validated(ctx).find((r) => r.job_id === Number(id));
  const full = row ? getFull(db, row.job_id) : null;
  if (!row || fingerprintOf(full.app, full.offer) !== row.fingerprint) return { app: 'candidature', message: 'Ce dossier a changé ou n’est plus validé : relisez-le dans « À valider ».' };
  const { offer, app } = full;
  const resume = db.prepare('SELECT * FROM resumes WHERE id = ?').get(app.cv_resume_id);
  const [cv, letter] = await attachmentsOf(ctx, { offer, app, profile, resume });
  const file = (f) => (f ? { name: f.name, base64: Buffer.from(f.content).toString('base64') } : null);
  return { ...out, cv: file(cv), letterFile: file(letter), letter: letter ? app.cover_letter : null, shortMessage: app.short_message ?? null };
}
