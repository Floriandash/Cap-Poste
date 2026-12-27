import { nb } from '../util/accord.js';
import fs from 'node:fs';
import path from 'node:path';
import { BOARDS, boardOf, boardQueries, cityFor, keepMatching } from './boards.js';
import { adBrowserDir, looksBlocked } from './ad-reader.js';
import { browserProfileDir, launchProfile, friendlyBrowserError } from '../util/browser-errors.js';
import { ageDaysFor } from '../search-config.js';
import { afterDetail } from './scraper-common.js';

/**
 * LIRE UN SITE DANS VOTRE NAVIGATEUR, sur votre clic. Une fenêtre visible (Chrome ou Edge installé, votre profil local) ouvre la recherche
 * du site avec vos métiers, comme vous le feriez ; le programme lit ce que la page affiche.
 *  - rien ne masque l'automatisation, aucun CAPTCHA n'est résolu, aucun identifiant n'est saisi : si le site demande une vérification,
 *    c'est à VOUS de la passer dans la fenêtre ; passé le délai, la lecture s'arrête et garde ce qui est déjà lu ;
 *  - volume d'une consultation à la main : quelques recherches, une page chacune, quelques fiches, une pause entre chaque.
 */
export const BROWSER_SITES = BOARDS.filter((b) => b.browser).map((b) => b.id);
const WAIT_USER_MS = 3 * 60_000;
const SETTLE_MS = 20_000; // au-delà, une page sans offre visible est considérée comme « aucun résultat »

export async function readSiteInBrowser(config, id, { playwright, waitMs = WAIT_USER_MS, settleMs = SETTLE_MS, pauseMs = 1500, maxQueries = 5, maxDetails = 15, known = () => false, headless = false, onStep = () => {}, log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const board = boardOf(id);
  if (!board?.browser) throw new Error('Ce site ne se lit pas dans le navigateur.');
  const search = config.search;
  const pw = playwright ?? (await import('playwright-core'));
  const dir = browserProfileDir(path.join(adBrowserDir(config), 'profile'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const attempts = config.mail?.webExecutable ? [{ executablePath: config.mail.webExecutable }] : (config.mail?.webChannel ? [config.mail.webChannel] : ['chrome', 'msedge']).map((channel) => ({ channel }));
  const { context, errors } = await launchProfile(pw.chromium, dir, { headless, viewport: { width: 1280, height: 900 } }, attempts);
  if (!context) throw new Error(friendlyBrowserError(errors, { product: `la lecture de ${board.label}` }));
  const found = new Map();
  let stopped = null;
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    /** Attend que `read` donne un résultat ; laisse la main à l'utilisateur si une vérification est affichée. */
    const waitFor = async (read) => {
      const t0 = now();
      let warned = false;
      for (;;) {
        await sleep(pauseMs);
        const text = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
        const blocked = looksBlocked(page.url(), text) || text.trim().length < 40;
        const got = await read();
        if (got) return got;
        if (blocked && !warned && now() - t0 > 4000) {
          warned = true;
          onStep(`${board.label} demande une vérification : passez-la dans la fenêtre, la lecture reprendra.`);
        }
        if (now() - t0 > (blocked ? waitMs : settleMs)) return blocked ? 'blocked' : null;
      }
    };
    const open = (url) => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const queries = boardQueries(search, maxQueries);
    for (const [i, q] of queries.entries()) {
      onStep(`${board.label} : « ${q} » (${i + 1}/${queries.length})`);
      await open(board.listUrl(q, 1, cityFor(search)));
      const list = await waitFor(async () => {
        const l = board.parse(await page.content().catch(() => ''));
        return l.length ? l : null;
      });
      if (list === 'blocked') {
        stopped = 'vérification du site non passée à temps';
        break;
      }
      for (const o of list ?? []) if (!found.has(o.sourceId)) found.set(o.sourceId, { ...o, source: id });
    }
    const cutoff = now() - (ageDaysFor(search, id) * 24 + 24) * 3600_000;
    const kept = keepMatching([...found.values()], search, cutoff, (e) => log?.({ source: id, ...e }));
    const todo = stopped || !board.detail ? [] : kept.filter((o) => !o.description && !known(o.url)).slice(0, maxDetails);
    for (const [i, o] of todo.entries()) {
      onStep(`${board.label} : annonce ${i + 1}/${todo.length}`);
      try {
        await open(o.url);
        const d = await waitFor(async () => board.detail(await page.content().catch(() => '')));
        if (d === 'blocked') {
          stopped = 'vérification du site non passée à temps';
          break;
        }
        if (!d) continue;
        for (const k of ['company', 'location', 'contractType', 'salary', 'remote', 'publishedAt', 'contactEmail']) o[k] ??= d[k];
        Object.assign(o, { description: d.description, skills: d.skills ?? [], raw: { ...o.raw, incomplete: !d.description } });
      } catch (e) {
        log?.({ source: id, offer: o.title, action: 'scrape.detail', result: `fiche non lue : ${e.message.split('\n')[0]}` });
      }
    }
    if (stopped && !found.size) throw new Error(`${board.label} demande une vérification qui n’a pas été passée à temps. Relancez et passez-la dans la fenêtre, ou ajoutez les annonces par leur lien.`);
    if (!found.size) throw new Error(`Aucune offre lisible sur ${board.label} : aucun résultat pour vos métiers, ou la page du site a changé.`);
    log?.({ source: id, action: 'browser.read', result: nb`${found.size} offre(s) lue(s), ${kept.length} pour vos métiers${stopped ? `, arrêt : ${stopped}` : ''}` });
    return { read: found.size, offers: afterDetail(kept, search, log, id), stopped };
  } finally {
    await context.close().catch(() => {});
  }
}
