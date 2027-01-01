/**
 * ENVOI par Outlook Web (EXPÉRIMENTAL), dans la session que vous avez ouverte vous-même. Sert aux adresses Outlook, Hotmail et Live,
 * dont Microsoft refuse souvent l'envoi par mot de passe d'application.
 *  - un message à la fois ; aucune adresse, aucun texte ajouté ;
 *  - AVANT « Envoyer », la page est relue : destinataire, objet, texte exact et pièces jointes. Le moindre écart arrête tout, rien ne part ;
 *  - APRÈS « Envoyer », le message doit apparaître dans « Éléments envoyés » ; sinon l'erreur porte `uncertain: true` et rien n'est jamais renvoyé ;
 *  - connexion, vérification ou CAPTCHA demandés : arrêt, c'est à vous de reprendre la main.
 * Les sélecteurs n'ont pas été vérifiés sur une vraie boîte pendant le développement : d'où l'essai obligatoire vers soi-même.
 */
import { launchWeb, looksLikeLogin, retryNav, WebSessionError } from './outlook-web.js';

const SUBJECT = 'input[aria-label*="objet" i], input[aria-label*="subject" i], input[placeholder*="objet" i], input[placeholder*="subject" i]';
const BODY = '[contenteditable="true"][aria-label*="corps" i], [contenteditable="true"][aria-label*="message body" i], [contenteditable="true"][role="textbox"][aria-multiline="true"]';
const SEND = /^(Envoyer|Send)(\s*\(.*\))?$/i;
const ATTACH = /^(Joindre|Insérer un fichier|Attach)/i;
const BROWSE = /(Parcourir cet ordinateur|Browse this computer)/i;
const ROW = '[role="option"][data-convid], div[data-convid]';
const lines = (s) => String(s ?? '').replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').split(/\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const stop = (why) => new WebSessionError(`Outlook Web : ${why} Rien n’est parti (un brouillon peut rester dans votre boîte).`);
const uncertain = (why) => Object.assign(new WebSessionError(`Outlook Web : ${why} Regardez dans vos messages envoyés : rien ne sera renvoyé automatiquement.`), { uncertain: true });

async function until(page, fn, timeout, step = 300) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await page.waitForTimeout(step);
  }
}

const guard = (page) => { if (looksLikeLogin(page.url())) throw stop('la session a expiré, reconnectez-vous dans « Comptes e-mail ».'); };

/** Nombre de messages envoyés portant cet objet (lecture de la liste, aucun message ouvert). */
async function sentCount(page, base, subject, { timeout }) {
  await page.goto(`${base}/sentitems`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await until(page, () => retryNav(page, () => page.$(ROW)), timeout);
  guard(page);
  const rows = await retryNav(page, () => page.$$eval(ROW, (els) => els.map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.innerText ?? ''}`)));
  const want = lines(subject).join(' ');
  return rows.filter((r) => lines(r).join(' ').includes(want)).length;
}

async function attach(page, files, timeout) {
  const payload = files.map((f) => ({ name: f.name, mimeType: f.contentType ?? 'application/octet-stream', buffer: Buffer.from(f.content) }));
  const input = page.locator('input[type="file"]').first();
  if (await input.count()) await input.setInputFiles(payload);
  else {
    const chooser = page.waitForEvent('filechooser', { timeout }).catch(() => null);
    const btn = page.getByRole('button', { name: ATTACH }).first();
    if (!(await btn.count())) throw stop('le bouton « Joindre » est introuvable.');
    await btn.click();
    const item = page.getByRole('menuitem', { name: BROWSE }).first();
    if (await until(page, () => item.count(), 3000)) await item.click();
    const fc = await chooser;
    if (!fc) throw stop('les pièces jointes n’ont pas pu être ajoutées.');
    await fc.setFiles(payload);
  }
  for (const f of files) if (!(await until(page, () => page.getByText(f.name, { exact: false }).count(), timeout))) throw stop(`la pièce jointe « ${f.name} » n’apparaît pas.`);
  if (!(await until(page, async () => (await page.locator('[role="progressbar"]:visible').count()) === 0, timeout))) throw stop('les pièces jointes ne finissent pas de charger.');
}

/** Rédige, relit puis envoie UN message dans une page déjà connectée. */
export async function sendInPage(page, config, { to, subject, text, attachments = [] }, { timeout = 30000 } = {}) {
  const base = config.mail.webUrl.replace(/\/inbox\/?$/, '');
  const before = await sentCount(page, base, subject, { timeout: Math.min(timeout, 15000) });
  await page.goto(`${base}/deeplink/compose?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(subject)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const body = page.locator(BODY).first();
  const ready = await until(page, async () => { guard(page); return (await retryNav(page, () => body.count())) && (await page.locator(SUBJECT).count()); }, timeout);
  if (!ready) throw stop('la fenêtre d’écriture ne s’est pas ouverte comme prévu.');

  // texte : remplace tout (une signature automatique d'Outlook doublerait la vôtre)
  await body.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  const all = String(text).replace(/\r/g, '').split('\n');
  for (const [i, l] of all.entries()) {
    if (i) await page.keyboard.press('Enter');
    if (l) await page.keyboard.insertText(l);
  }
  if (attachments.length) await attach(page, attachments, timeout);

  // relecture de la page avant d'envoyer : exactement ce qui a été validé, sinon rien
  if ((await page.locator(SUBJECT).first().inputValue()).trim() !== String(subject).trim()) throw stop('l’objet affiché n’est pas celui que vous avez validé.');
  if (lines(await body.innerText()).join('\n') !== lines(text).join('\n')) throw stop('le texte affiché n’est pas celui que vous avez validé.');
  const people = await page.evaluate((bodySel) => {
    const text = [...document.querySelectorAll('body *')].filter((e) => !e.closest(bodySel) && !/^(SCRIPT|STYLE)$/.test(e.tagName))
      .flatMap((e) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.tagName === 'INPUT' ? null : [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ')]);
    return text.filter(Boolean).join('\n').toLowerCase();
  }, BODY);
  if (!people.includes(String(to).toLowerCase())) throw stop('le destinataire n’apparaît pas dans le message.');

  const send = page.getByRole('button', { name: SEND });
  if ((await send.count()) < 1) throw stop('le bouton « Envoyer » est introuvable.');
  guard(page);
  // à partir d'ici, tout doute est signalé comme « à vérifier »
  try {
    await send.first().click({ timeout: 10000 });
    // la fenêtre d'écriture doit se fermer d'elle-même : la quitter trop tôt pourrait couper l'envoi
    if (!(await until(page, async () => page.isClosed() || (await body.count()) === 0, timeout).catch(() => page.isClosed()))) throw new Error('la fenêtre d’écriture est restée ouverte');
    const check = await page.context().newPage();
    const end = Date.now() + timeout;
    do {
      if ((await sentCount(check, base, subject, { timeout: 5000 })) > before) return { real: true, id: null, response: 'présent dans les éléments envoyés' };
      await check.waitForTimeout(1500);
    } while (Date.now() < end);
  } catch (e) {
    throw uncertain(`le départ n’a pas pu être confirmé (${String(e.message).split('\n')[0]}).`);
  }
  throw uncertain('le message n’apparaît pas dans les éléments envoyés.');
}

export async function sendWithWeb(config, msg, { playwright, headless, timeout } = {}) {
  const ctx = await launchWeb(config, { playwright, headless });
  try {
    return await sendInPage(ctx.pages()[0] ?? (await ctx.newPage()), config, msg, { timeout });
  } finally {
    await ctx.close().catch(() => {});
  }
}
