import fs from 'node:fs';
import path from 'node:path';
import { createPoliteReader, jobPostingOf, ScrapeBlockedError } from './scrape.js';
import { mapJobPosting } from './careersite.js';
import { createScrapeCache } from './scrape-cache.js';
import { DETAIL_TTL } from './scraper-common.js';
import { completeOffer, safeJson } from '../db/jobs.js';
import { friendlyBrowserError, browserProfileDir, launchProfile } from '../util/browser-errors.js';
import { htmlToText, trimLineEnds } from '../util/text.js';
import { assertPublicUrl } from '../util/safe-fetch.js';

/**
 * COMPLÉTER LES ANNONCES INCOMPLÈTES (titre, entreprise et lieu seulement), à la demande, depuis la page de l'offre.
 * Trois voies, de la plus discrète à la plus manuelle — aucune ne cherche à masquer l'automatisation :
 *  1. lecture polie de la fiche publique (robots.txt respecté, données structurées JSON-LD) : étape automatique de la recherche ;
 *  2. VOTRE navigateur (profil local déjà connecté à vos comptes), sur clic, une fiche à la fois : si le site demande une vérification
 *     (CAPTCHA, connexion), la fenêtre reste ouverte pour que VOUS la passiez ; au-delà du délai, on s'arrête ;
 *  3. marque-page « Envoyer à mon agent » ou collage manuel (page offre) : le texte vient de ce que vous voyez dans votre navigateur.
 */
const MIN_DESCRIPTION = 150;

/** Fiche HTML → champs de l'offre (données structurées) ; null si la page n'en contient pas ou si le texte est trop court. */
export function adFromHtml(html, url) {
  const jp = jobPostingOf(html);
  if (!jp) return null;
  const o = mapJobPosting(jp, { siteName: 'annonce', pageUrl: url });
  return o.description && o.description.length >= MIN_DESCRIPTION ? o : null;
}

/** Texte visible d'une page (navigateur ou marque-page) : description reconnue par le site si possible, sinon texte nettoyé. */
export function adFromText(text) {
  const t = trimLineEnds(String(text ?? '').replace(/\r/g, '')).replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 60_000 ? t.slice(0, 60_000) : t;
}

/** Applique le texte trouvé à l'offre #id (empreintes recalculées, score remis à zéro). */
export function applyAd(db, id, { description, company, location, contract, salary }, via) {
  completeOffer(db, id, { description, company, location, contract, salary, via });
}

/** Lecture polie d'une offre. @returns {{ok:boolean, reason?:string, blocked?:boolean}} */
export async function enrichOne(ctx, id, { fetchImpl, sleep, log } = {}) {
  const { db, config } = ctx;
  const row = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(id);
  if (!row?.url) return { ok: false, reason: 'aucun lien vers l’annonce' };
  const reader = createPoliteReader({ fetchImpl, sleep, delayMs: 800, log });
  const cache = createScrapeCache({ dir: config.dataDir ? path.join(config.dataDir, 'scrape-cache') : undefined });
  const mark = (extra) => {
    const raw = { ...safeJson(row.raw, {}), enrich: { at: new Date().toISOString(), ...extra } };
    db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?').run(JSON.stringify(raw), id);
  };
  try {
    let ad = cache.get(`detail:${row.url}`, DETAIL_TTL);
    if (ad === undefined) {
      ad = adFromHtml(await reader.get(row.url), row.url);
      if (ad) cache.set(`detail:${row.url}`, ad);
    }
    if (!ad) {
      mark({ ok: false, reason: 'pas de données structurées' });
      return { ok: false, reason: 'la page ne contient pas l’annonce lisible automatiquement' };
    }
    applyAd(db, id, { description: ad.description, company: /non communiqu/i.test(row.company ?? '') ? ad.company : undefined, location: row.location ? undefined : ad.location, contract: row.contract_type ? undefined : ad.contractType, salary: row.salary ? undefined : ad.salary }, 'lecture polie');
    return { ok: true };
  } catch (e) {
    const blocked = e instanceof ScrapeBlockedError;
    mark({ ok: false, reason: blocked ? 'accès refusé par le site' : e.message, blocked });
    return { ok: false, blocked, reason: blocked ? 'le site refuse la lecture automatique' : e.message };
  }
}

/** Textes de pages de blocage : on laisse la main à l'utilisateur au lieu d'insister. */
export const looksBlocked = (url, text) => /(login|uas\/|checkpoint|authwall|signup|challenge|captcha)/i.test(String(url)) || /(vérif(iez|ication) (que )?vous (êtes|n.êtes)|are you a robot|verify you are human|captcha|access denied|accès refusé)/i.test(String(text).slice(0, 600));

export const adBrowserDir = (config) => path.join(config.dataDir, 'ad-browser');

/**
 * Ouvre l'annonce dans VOTRE navigateur (fenêtre visible, profil local persistant pour rester connecté à vos comptes) et lit le texte affiché.
 * Une vérification de sécurité affichée par le site est à passer par vous : la fenêtre reste ouverte jusqu'à `waitMs`, puis on s'arrête.
 */
export async function readInBrowser(config, url, { playwright, waitMs = 3 * 60_000, headless = false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  // jamais une page de votre machine ou de votre réseau, même après une redirection (un navigateur de test ne sort pas sur le réseau)
  const publicOnly = (u) => assertPublicUrl(u, { resolve: !playwright });
  await publicOnly(url);
  const pw = playwright ?? (await import('playwright-core'));
  const dir = browserProfileDir(path.join(adBrowserDir(config), 'profile'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const wanted = config.mail?.webChannel ? [config.mail.webChannel] : ['chrome', 'msedge'];
  const attempts = config.mail?.webExecutable ? [{ executablePath: config.mail.webExecutable }] : wanted.map((channel) => ({ channel }));
  const { context: ctx, errors } = await launchProfile(pw.chromium, dir, { headless, viewport: { width: 1280, height: 900 } }, attempts);
  if (!ctx) throw new Error(friendlyBrowserError(errors, { product: 'la lecture des annonces' }));
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const deadline = Date.now() + waitMs;
    for (;;) {
      await sleep(1500);
      const [cur, text, html] = [page.url(), await page.evaluate(() => document.body?.innerText ?? '').catch(() => ''), await page.content().catch(() => '')];
      if (!looksBlocked(cur, text) && text.length > 400) {
        for (const u of [cur, page.url()]) if (/^https?:/i.test(u)) await publicOnly(u);
        const ad = adFromHtml(html, cur);
        return { text: adFromText(ad?.description ?? text), structured: ad, title: await page.title().catch(() => '') };
      }
      if (Date.now() > deadline) throw new Error('Le site demande une vérification que vous n’avez pas terminée à temps : réessayez, ou utilisez le marque-page / le collage.');
    }
  } finally {
    await ctx.close().catch(() => {});
  }
}

export { htmlToText };
