import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { reviewChecks, processSendQueue, setSetting, newIdemKey, validateApplication } from '../src/sending/queue.js';
import * as P from '../src/experimental/plan.js';
import * as X from '../src/experimental/extension.js';
import { sendInPage } from '../src/mail/outlook-web-send.js';
import { accountSender } from '../src/mail/sender.js';
import { accountsOf } from '../src/mail/accounts/hub.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const CHROME = '/opt/pw-browsers/chromium';
const noChrome = fs.existsSync(CHROME) ? false : 'navigateur absent';
let seq = 0;

/** Compte SMTP de test (aucun réseau) : on compte ce qui part. */
async function setup({ trial = false, tested = true } = {}) {
  const ctx = withLetterModel(await seededCtx({}));
  const sent = [];
  ctx.mailDeps = { passphrase: 'x', smtpFactory: () => ({ sendMail: async (m) => { if (ctx.smtpFail) throw ctx.smtpFail; sent.push(m); return { messageId: `m${sent.length}`, rejected: [] }; }, close() {} }) };
  const hub = accountsOf(ctx);
  const acc = hub.addImap({ address: 'moi@gmail.com', provider: 'gmail', password: 'app' });
  hub.setSending(acc.id, true);
  if (!trial) setSetting(ctx.db, 'trial_off', '1');
  if (tested) { await P.sendSelfTest(ctx); P.confirmTest(ctx, true); sent.length = 0; }
  P.saveSchedule(ctx.db, { days: [1, 2, 3, 4, 5], from: '09:00', to: '10:00', gap: 30 });
  return { ctx, sent, hub };
}
async function prepared(ctx, { email = `rh${++seq}@acme.fr`, company = `Acme ${++seq}`, url = `https://jobs.example/offre/${++seq}` } = {}) {
  const id = saveOffer(ctx.db, offerBase({ sourceId: `x${++seq}`, company, contactEmail: email, url })).id;
  await A.prepareApplication(ctx, id, { prepareDocuments });
  return id;
}
const item = (ctx, id) => ({ jobId: id, fingerprint: reviewChecks(ctx, id).fingerprint, idemKey: newIdemKey() });
const row = (ctx, id) => ctx.db.prepare('SELECT * FROM send_queue WHERE job_id = ? ORDER BY id DESC').get(id);
const status = (ctx, id) => A.getApplicationByJob(ctx.db, id).status;
const S = { days: [1, 2, 3, 4, 5], from: '09:00', to: '10:00', gap: 30 };
const local = (d) => `${d.getDay()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

test('créneaux : dans la plage, espacés, jours choisis seulement, jamais avant les 10 minutes d’annulation', () => {
  const friday = new Date(2027, 0, 8, 9, 25); // vendredi
  assert.deepEqual(P.nextSlots(S, 3, { at: friday }).map(local), ['5 09:35', '1 09:00', '1 09:30']);
  assert.deepEqual(P.nextSlots(S, 1, { at: friday, taken: [new Date(2027, 0, 11, 9, 30).toISOString()] }).map(local), ['1 10:00']);
  assert.deepEqual(P.nextSlots(S, 1, { at: new Date(2027, 0, 9, 14, 0) }).map(local), ['1 09:00']);
});

test('réglages : valeurs incohérentes refusées', async () => {
  const { ctx } = await setup({ tested: false });
  assert.throws(() => P.saveSchedule(ctx.db, { ...S, days: [] }), /au moins un jour/);
  assert.throws(() => P.saveSchedule(ctx.db, { ...S, from: '11:00' }), /après l’heure de début/);
  assert.throws(() => P.saveSchedule(ctx.db, { ...S, gap: 1 }), /non prévu/);
});

test('essai : va à sa propre adresse, compte seulement après confirmation de réception', async () => {
  const { ctx, sent } = await setup({ tested: false });
  const id = await prepared(ctx);
  assert.throws(() => P.scheduleBatch(ctx, [item(ctx, id)]), /essai/);
  await P.sendSelfTest(ctx, { address: 'quelquun@autre.fr' });
  assert.equal(sent[0].to, 'moi@gmail.com', 'compte connu : aucune autre adresse possible');
  assert.equal(sent[0].attachments.length, 1);
  assert.equal(P.testPassed(ctx), false, '« accepté par le serveur » ne suffit pas');
  P.confirmTest(ctx, false);
  assert.throws(() => P.scheduleBatch(ctx, [item(ctx, id)]), /essai/);
  ctx.smtpFail = Object.assign(new Error('non'), { code: 'EAUTH' });
  await assert.rejects(P.sendSelfTest(ctx), /Authentification refusée/);
  assert.equal(P.expSettings(ctx.db).test.status, 'failed');
});

test('lot relu : chacun part à son créneau, le contenu relu exactement, un dossier modifié ne part pas', async () => {
  const { ctx, sent } = await setup();
  const [a, b] = [await prepared(ctx), await prepared(ctx)];
  const stale = { ...item(ctx, b), fingerprint: 'autre' };
  const at = new Date();
  const r = P.scheduleBatch(ctx, [item(ctx, a), stale], { at });
  assert.equal(r.done.length, 1);
  assert.match(r.refused[0].reason, /a changé/);
  P.scheduleBatch(ctx, [item(ctx, b)], { at });
  const [ra, rb] = [row(ctx, a), row(ctx, b)];
  assert.ok(new Date(rb.due_at) - new Date(ra.due_at) >= 30 * 60000);
  assert.ok(P.inWindow(S, new Date(ra.due_at)));
  assert.equal((await processSendQueue(ctx, { at })).sent, 0);
  await processSendQueue(ctx, { at: new Date(ra.due_at) });
  assert.deepEqual([sent.length, status(ctx, a), status(ctx, b)], [1, 'APPLIED', 'APPROVED']);
  A.updateDocuments?.(ctx, b, { email_body: 'autre texte' });
  if (status(ctx, b) === 'APPROVED') ctx.db.prepare("UPDATE applications SET email_body = 'autre' WHERE job_id = ?").run(b);
  await processSendQueue(ctx, { at: new Date(rb.due_at) });
  assert.equal(sent.length, 1, 'modifié après validation : rien ne part');
});

test('ordinateur éteint : envoi décalé au créneau suivant ; annonce dépassée entre-temps : rien ne part', async () => {
  const { ctx, sent } = await setup();
  const [a, b] = [await prepared(ctx), await prepared(ctx)];
  P.scheduleBatch(ctx, [item(ctx, a), item(ctx, b)]);
  const due = new Date(row(ctx, a).due_at);
  const late = new Date(due.getTime() + 26 * 3600000);
  ctx.db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?').run(JSON.stringify({ deadline: due.toISOString().slice(0, 10) }), b);
  P.replan(ctx, { at: new Date(late.getTime() + 48 * 3600000) });
  assert.equal(row(ctx, a).status, 'pending');
  assert.ok(new Date(row(ctx, a).due_at) > late);
  assert.deepEqual([row(ctx, b).status, status(ctx, b)], ['cancelled', 'READY']);
  await processSendQueue(ctx, { at: new Date(row(ctx, a).due_at) });
  assert.equal(sent.length, 1);
});

test('même entreprise ou même adresse : un seul envoi programmé', async () => {
  const { ctx } = await setup();
  const [a, b, c] = [await prepared(ctx, { company: 'Duo', email: 'un@duo.fr' }), await prepared(ctx, { company: 'DUO', email: 'deux@duo.fr' }), await prepared(ctx, { company: 'Autre', email: 'un@duo.fr' })];
  const r = P.scheduleBatch(ctx, [a, b, c].map((id) => item(ctx, id)));
  assert.deepEqual([r.done.length, r.refused.length], [1, 2]);
});

test('sans relecture : éteint par défaut, consentement et essai exigés, seulement sans blocage ni alerte', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  ctx.db.prepare('UPDATE applications SET match_score = 95 WHERE job_id = ?').run(id);
  ctx.db.prepare('UPDATE job_offers SET match_score = 95 WHERE id = ?').run(id);
  assert.equal(P.runAuto(ctx).done.length, 0, 'éteint par défaut');
  assert.throws(() => P.setAuto(ctx, { on: true, minScore: 80 }), /Cochez/);
  P.setAuto(ctx, { on: true, minScore: 80, confirmed: true, adNotes: true });
  const alerts = reviewChecks(ctx, id).alerts;
  assert.equal(P.autoEligible(ctx).length, alerts.some((a) => !a.startsWith('annonce : ')) ? 0 : 1, alerts.join(' | '));
  // une alerte suffit à l'écarter
  ctx.db.prepare("UPDATE applications SET cover_letter = cover_letter || ? WHERE job_id = ?").run('\n\nSynergie synergie, je suis passionné, motivé et dynamique.', id);
  const c = reviewChecks(ctx, id);
  assert.ok([...c.blocks, ...c.alerts.filter((a) => !a.startsWith('annonce : '))].length > 0, 'le texte ajouté doit être signalé');
  assert.equal(P.runAuto(ctx).done.length, 0);
});

test('sans relecture : un dossier net part au créneau, et une annulation n’est jamais re-validée toute seule', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  ctx.db.prepare("UPDATE applications SET match_score = 95, cover_letter = NULL, letter_mode = 'none' WHERE job_id = ?").run(id);
  const c = reviewChecks(ctx, id);
  assert.deepEqual([c.blocks, c.alerts.filter((a) => !a.startsWith('annonce : '))], [[], []]);
  assert.ok(c.alerts.length);
  P.setAuto(ctx, { on: true, minScore: 90, confirmed: true });
  assert.equal(P.runAuto(ctx).done.length, 0, 'règle stricte par défaut : une remarque sur l’annonce suffit à retenir le dossier');
  P.setAuto(ctx, { on: true, minScore: 90, confirmed: true, adNotes: true });
  assert.equal(P.runAuto(ctx).done.length, 1);
  assert.match(row(ctx, id).detail, /sans relecture/);
  const { cancelSend } = await import('../src/sending/queue.js');
  cancelSend(ctx, row(ctx, id).id);
  assert.equal(P.runAuto(ctx).done.length, 0);
  // pause, mode essai ou essai perdu : rien
  const other = await prepared(ctx);
  ctx.db.prepare("UPDATE applications SET match_score = 95, cover_letter = NULL, letter_mode = 'none' WHERE job_id = ?").run(other);
  setSetting(ctx.db, 'paused', '1');
  assert.equal(P.runAuto(ctx).done.length, 0);
  setSetting(ctx.db, 'paused', '0');
  setSetting(ctx.db, 'trial_off', '0');
  assert.equal(P.runAuto(ctx).done.length, 0);
});

test('départ non confirmé : « à vérifier », jamais renvoyé', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  P.scheduleBatch(ctx, [item(ctx, id)]);
  const due = new Date(row(ctx, id).due_at);
  const send = async () => { throw Object.assign(new Error('doute'), { uncertain: true }); };
  await processSendQueue(ctx, { at: due, send });
  assert.equal(row(ctx, id).status, 'uncertain');
  let again = 0;
  await processSendQueue(ctx, { at: due, send: async () => { again++; return { sent: true }; } });
  assert.equal(again, 0);
});

test('Outlook Web : aucun envoi par cette voie sans essai reçu', async () => {
  const ctx = await seededCtx({});
  fs.mkdirSync(path.join(ctx.config.dataDir, 'outlook-web', 'profile'), { recursive: true });
  fs.writeFileSync(path.join(ctx.config.dataDir, 'outlook-web', 'session.json'), '{}');
  assert.equal(accountSender(ctx), null);
  setSetting(ctx.db, 'experimental', JSON.stringify({ test: { kind: 'web', address: 'moi@live.fr', status: 'sent' } }));
  assert.equal(accountSender(ctx), null);
  setSetting(ctx.db, 'experimental', JSON.stringify({ test: { kind: 'web', address: 'moi@live.fr', status: 'ok' } }));
  assert.equal(accountSender(ctx).account.address, 'moi@live.fr');
});

// — Fausse page Outlook : mêmes repères que la vraie (rôles et libellés), envoi enregistré par le serveur de test
const OUTLOOK = (mode) => `<!doctype html><meta charset="utf-8"><body><div id="app"></div><script>
const q=new URLSearchParams(location.search),app=document.getElementById('app');
if(location.pathname.endsWith('/sentitems')){fetch('/sent').then(r=>r.json()).then(l=>{app.innerHTML='<div role="option" data-convid="0">Ancien message</div>'+l.map((m,i)=>'<div role="option" data-convid="'+(i+1)+'">'+m.subject+'</div>').join('')})}
else{app.innerHTML='<span title="'+q.get('to')+'">Destinataire</span><input aria-label="Ajouter un objet"><div contenteditable="true" role="textbox" aria-multiline="true" aria-label="Corps du message"><p>Signature Outlook</p></div><button>Joindre</button><div id="f"></div><button>Envoyer</button>';
const s=app.querySelector('input');s.value=${mode === 'objet' ? "'Autre objet'" : "q.get('subject')"};const [j,e]=app.querySelectorAll('button');
j.onclick=()=>{const i=document.createElement('input');i.type='file';i.multiple=true;i.onchange=()=>{f.textContent=[...i.files].map(x=>x.name).join(' ');};i.click();};
e.onclick=()=>{const b=app.querySelector('[contenteditable]').innerText;const m={to:q.get('to'),subject:s.value,text:b,files:f.textContent};fetch('/${mode === 'perdu' ? 'perdu' : 'send'}',{method:'POST',body:JSON.stringify(m)}).then(()=>{app.innerHTML=''})};}
</script>`;
async function fakeOutlook(mode) {
  const sent = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/sent') return res.end(JSON.stringify(sent));
    if (req.method === 'POST') { let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => { if (req.url === '/send') sent.push(JSON.parse(b)); res.end('ok'); }); }
    if (mode === 'login') { if (!req.url.startsWith('/login')) { res.writeHead(302, { location: '/login' }); return res.end(); } return res.end('connexion'); }
    res.setHeader('content-type', 'text/html');
    return res.end(OUTLOOK(mode));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { sent, srv, config: { mail: { webUrl: `http://127.0.0.1:${srv.address().port}/mail/0/inbox` } } };
}
const MSG = { to: 'moi@live.fr', subject: 'Candidature : Chargée de projet', text: 'Bonjour,\n\nVoici ma candidature.\nMerci.\n\nJeanne Exemple', attachments: [{ name: 'CV - Jeanne Exemple.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }] };

test('Outlook Web : envoie exactement le texte validé ; au moindre écart, rien ne part ; sans preuve de départ, « à vérifier »', { skip: noChrome }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: CHROME });
  const run = async (mode, timeout) => {
    const o = await fakeOutlook(mode);
    const page = await (await browser.newContext()).newPage();
    try { return { sent: o.sent, r: await sendInPage(page, o.config, MSG, { timeout }) }; } catch (e) { return { sent: o.sent, e }; } finally { await page.close(); o.srv.closeAllConnections(); o.srv.close(); }
  };
  try {
    const ok = await run('ok', 5000);
    assert.equal(ok.e, undefined, ok.e?.message);
    assert.equal(ok.r.real, true);
    assert.equal(ok.sent.length, 1);
    assert.ok(!/Signature Outlook/.test(ok.sent[0].text));
    assert.match(ok.sent[0].files, /CV - Jeanne Exemple\.pdf/);
    const bad = await run('objet', 2000);
    assert.match(bad.e.message, /objet affiché/);
    assert.ok(!bad.e.uncertain && !bad.sent.length);
    const lost = await run('perdu', 1500);
    assert.equal(lost.e.uncertain, true);
    const login = await run('login', 1500);
    assert.match(login.e.message, /session a expiré/);
    assert.ok(!login.e.uncertain);
  } finally { await browser.close(); }
});

// — Extension
const matcher = () => { const g = {}; vm.runInNewContext(fs.readFileSync(new URL('../src/experimental/extension/remplir.js', import.meta.url), 'utf8'), Object.assign(g, { globalThis: g })); return g.candidatureMatch; };

test('extension : reconnaît les champs sûrs, jamais une question ni une donnée personnelle', () => {
  const m = matcher();
  const t = (label, o = {}) => m({ type: 'text', label, ...o });
  assert.deepEqual(['Prénom *', 'First Name', 'Nom', 'Nom de famille', 'Nom et prénom', 'E-mail', 'Adresse e-mail', 'Téléphone portable', 'Ville', 'Lettre de motivation', 'LinkedIn URL', 'Votre message'].map((l) => t(l)),
    ['firstName', 'firstName', 'name', 'lastName', 'fullName', 'email', 'email', 'phone', 'city', 'letter', 'linkedin', 'shortMessage']);
  for (const l of ['Prétentions salariales', 'Salary expectations', 'Disponibilité', 'Date de naissance', 'Ville de naissance', 'Ville souhaitée', 'Nom de votre entreprise actuelle', 'E-mail du recruteur', 'Pourquoi cette ville ?', 'Nationalité', 'RQTH', 'Autorisation de travail', 'Champ inconnu', 'Mobilité', 'Nom du manager']) assert.equal(t(l), null, l);
  assert.equal(m({ type: 'text', label: '', name: 'candidate[first_name]' }), 'firstName');
  assert.equal(m({ type: 'email', label: 'Contact', autocomplete: 'email' }), 'email');
  assert.equal(m({ type: 'file', label: 'CV' }), 'cvFile');
  assert.equal(m({ type: 'file', label: 'Lettre de motivation' }), 'letterFile');
  assert.equal(m({ type: 'file', label: 'CV et lettre de motivation' }), null);
  assert.equal(m({ type: 'file', label: 'Portfolio' }), null);
});

const FORM = `<!doctype html><meta charset="utf-8"><form onsubmit="window.envoye=1;return false">
<label>Prénom <input id="p"></label><label>Nom <input id="n"></label><label>E-mail <input id="e" value="deja@la.fr"></label><label>Téléphone <input id="t"></label>
<label>Salaire souhaité <input id="s"></label><label>Lettre de motivation <textarea id="l"></textarea></label><label><input type="checkbox" id="c"> J’accepte</label>
<label>Contrat <select id="k"><option value="">Choisir</option><option>CDI</option></select></label><label>CV <input type="file" id="f"></label><div class="h-captcha"></div><button>Envoyer</button></form>`;

test('extension : remplit les champs vides, ne coche rien, n’envoie rien, signale le CAPTCHA et s’arrête devant une vérification', { skip: noChrome }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    const page = await browser.newPage();
    let host = 'jobs.example';
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: FORM }));
    const data = { firstName: 'Jeanne', lastName: 'Exemple', email: 'j@e.fr', phone: '06 00 00 00 00', letter: 'Bonjour,\n\nMa lettre.', cv: { name: 'CV.pdf', base64: Buffer.from('%PDF').toString('base64') } };
    const run = async (before) => { await page.goto(`https://${host}/x`); await page.addScriptTag({ path: 'src/experimental/extension/remplir.js' }); if (before) await page.evaluate(before); return page.evaluate((d) => window.candidatureRemplir(d), data); };
    const r = await run();
    assert.deepEqual(await page.evaluate(() => ['p', 'n', 'e', 't', 's', 'l', 'k'].map((i) => document.getElementById(i).value).concat(document.getElementById('f').files[0].name, document.getElementById('c').checked, window.envoye ?? null)),
      ['Jeanne', 'Exemple', 'deja@la.fr', '06 00 00 00 00', '', 'Bonjour,\n\nMa lettre.', '', 'CV.pdf', false, null]);
    assert.equal(r.captcha, true);
    for (const l of ['Salaire souhaité', 'J’accepte', 'Contrat']) assert.ok(r.left.some((x) => x.includes(l)), l);
    const wall = await run(() => { const d = document.createElement('div'); d.id = 'challenge-form'; d.textContent = 'Vérification'; document.body.append(d); });
    assert.match(wall.stop, /CAPTCHA/);
    assert.equal(await page.inputValue('#p'), '');
    host = 'www.linkedin.com';
    assert.match((await run()).stop, /LinkedIn/);
  } finally { await browser.close(); }
});

test('extension : clé exigée, page web refusée, CV et lettre seulement pour un dossier validé et inchangé', async () => {
  const { ctx } = await setup();
  const url = 'https://carrieres.acme.example/offres/12';
  const id = await prepared(ctx, { email: null, url });
  const { server, csrfToken, url: base } = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const post = (p, b = {}) => fetch(`${base}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrfToken, ...b }) });
    await post('/reglages/experimental/extension');
    const dir = X.extensionDir(ctx.config);
    const key = /"cle":"(\w+)"/.exec(fs.readFileSync(path.join(dir, 'config.js'), 'utf8'))[1];
    for (const f of ['manifest.json', 'popup.html', 'popup.js', 'remplir.js']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const get = (p, h = {}) => fetch(`${base}${p}`, { headers: { 'x-candidature-cle': key, ...h } });
    const q = encodeURIComponent(`${url}/postuler?x=1`);
    assert.equal((await get(`/extension/dossiers?url=${q}`, { 'x-candidature-cle': 'faux' })).status, 403);
    assert.equal((await get(`/extension/dossiers?url=${q}`, { origin: 'https://site.example' })).status, 403);
    assert.deepEqual((await (await get(`/extension/dossiers?url=${q}`)).json()).dossiers, [], 'pas encore validé');
    assert.match((await (await get(`/extension/dossier?id=${id}&url=${q}`)).json()).message, /plus validé/);
    validateApplication(ctx, id, item(ctx, id));
    const list = await (await get(`/extension/dossiers?url=${q}`)).json();
    assert.deepEqual([list.dossiers.length, list.choisi], [1, id]);
    const d = await (await get(`/extension/dossier?id=${id}&url=${q}`)).json();
    assert.deepEqual([d.firstName, d.lastName, d.email], ['Jeanne', 'Exemple', 'jeanne.exemple@example.org']);
    assert.equal(Buffer.from(d.cv.base64, 'base64').subarray(0, 4).toString(), '%PDF');
    assert.equal(d.letter, A.getApplicationByJob(ctx.db, id).cover_letter);
    assert.match((await (await get(`/extension/dossier?id=${id}&url=${encodeURIComponent('https://fr.indeed.com/x')}`)).json()).message, /Indeed/);
    ctx.db.prepare("UPDATE applications SET cover_letter = 'autre' WHERE job_id = ?").run(id);
    assert.match((await (await get(`/extension/dossier?id=${id}&url=${q}`)).json()).message, /changé/);
  } finally { server.close(); }
});

test('prénom et nom : jamais devinés au-delà de deux mots', async () => {
  const { ctx } = await setup({ tested: false });
  const n = (full) => X.formNames(ctx.db, { identity: { full_name: full } });
  assert.deepEqual(n('Jeanne Exemple'), { first: 'Jeanne', last: 'Exemple' });
  assert.deepEqual(n('Jeanne Marie Exemple'), { first: null, last: null });
  X.saveFormNames(ctx.db, { first: 'Jeanne Marie', last: 'Exemple' });
  assert.deepEqual(n('Jeanne Marie Exemple'), { first: 'Jeanne Marie', last: 'Exemple' });
});

test('page Expérimental : dans Réglages, sans nouveau menu ; un lot coché est programmé, puis annulable', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  const { server, csrfToken, url: base } = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = async (p) => (await fetch(`${base}${p}`)).text();
    assert.match(await page('/reglages'), /href="\/reglages\/experimental"/);
    const html = await page('/reglages/experimental');
    assert.ok(!/<nav[^>]*>(?:(?!<\/nav>)[\s\S])*experimental/.test(html), 'pas dans la barre de navigation');
    assert.match(html, /J’ai relu ce dossier/);
    const val = (n) => new RegExp(`name="${n}" value="([^"]+)"`).exec(html)[1];
    const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrfToken, ...b }) });
    assert.match(decodeURIComponent((await post('/reglages/experimental/programmer', {})).headers.get('location')), /err=.*J’ai relu/);
    await post('/reglages/experimental/programmer', { relu: String(id), [`fp_${id}`]: val(`fp_${id}`), [`idem_${id}`]: val(`idem_${id}`) });
    assert.equal(status(ctx, id), 'APPROVED');
    assert.match(await page('/reglages/experimental'), /Programmés/);
    assert.match(await page('/reglages'), /envoyé sans votre validation/);
    P.setAuto(ctx, { on: true, minScore: 80, confirmed: true });
    const auto = await page('/a-valider');
    assert.ok(!/envoyé sans votre (validation|clic)/.test(auto) && /Envoi sans relecture activé/.test(auto), 'aucune promesse fausse quand l’option est activée');
    P.setAuto(ctx, { on: false });
    await post(`/reglages/experimental/annuler/${row(ctx, id).id}`, {});
    assert.equal(status(ctx, id), 'READY');
  } finally { server.close(); }
});
