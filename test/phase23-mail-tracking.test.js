import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { createMailer } from '../src/mail/index.js';
import { accountsOf, createAccountHub } from '../src/mail/accounts/hub.js';
import { dedupe, processNewMail, mailSources } from '../src/mail/tracking.js';
import { checkInbox, processMessages } from '../src/mail/inbox.js';
import { nextActionFor, nextActionText } from '../src/mail/next-action.js';
import { fingerprintOf, makeMessage } from '../src/mail/accounts/normalize.js';
import { collectOffers, defaultSources } from '../src/sources/index.js';
import { saveOffer } from '../src/db/jobs.js';
import { seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';


async function appliedCtx() {
  const ctx = await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } });
  saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', company: 'Groupe Acme', url: 'https://t/1', sourceId: 'FT777888', contactEmail: 'rh@acme.fr' }));
  saveOffer(ctx.db, offerBase({ title: 'Chargée de communication digitale', company: 'Autre Société', url: 'https://t/2', sourceId: 'FT111222', contactEmail: 'jobs@autre.fr' }));
  const when = '2026-10-01T10:00:00.000Z';
  for (const [id, mail] of [[1, 'rh@acme.fr'], [2, 'jobs@autre.fr']]) {
    ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ?, email_subject = ? WHERE job_id = ?").run(when, `Candidature – Chargé de communication – Jeanne Exemple (réf. FT${id === 1 ? '777888' : '111222'})`, id);
    ctx.db.prepare('INSERT INTO contacts (application_id, company, email, source, created_at) VALUES (?,?,?,?,?)').run(id, id === 1 ? 'Groupe Acme' : 'Autre Société', mail, 'offre', when);
  }
  return ctx;
}

// ── faux fournisseurs ───────────────────────────────────────────────────────────────────────────────────────────
const RECENT = new Date(Date.now() - 2 * 86400_000);
const REPLY = (id = 'reply1@acme.fr') => ({ id, from: 'RH Acme <rh@acme.fr>', subject: 'Re: Candidature', body: 'Bonjour, nous souhaitons vous rencontrer pour un entretien la semaine prochaine. Quelles sont vos disponibilités ?', date: RECENT });
const ALERT = { id: 'alert1@indeed.com', from: 'Indeed <alert@indeed.com>', subject: '1 nouvelle offre : chargé de communication', body: '', date: RECENT, html: '<a href="https://fr.indeed.com/rc/clk?jk=abc123def456">Chargé de communication H/F</a><br>Agence Exemple<br>Suresnes (92)<br>CDI' };

const rfc = (m) => Buffer.from(`From: ${m.from}\r\nTo: jeanne@example.org\r\nSubject: ${m.subject}\r\nDate: ${m.date.toUTCString()}\r\nMessage-ID: <${m.id}>\r\nContent-Type: ${m.html ? 'text/html' : 'text/plain'}; charset=utf-8\r\n\r\n${m.html ?? m.body}\r\n`);
function imapFake(mails, { fail = false } = {}) {
  const log = { searches: [] };
  const list = mails.map((m, i) => ({ uid: i + 1, source: rfc(m), date: m.date }));
  const factory = () => ({
    on() {},
    mailbox: { exists: list.length, uidValidity: 5n },
    async connect() { if (fail) throw Object.assign(new Error('x'), { authenticationFailed: true }); },
    async getMailboxLock() { return { release() {} }; },
    async search(q) { log.searches.push(q); if (q.uid) { const lo = Number(String(q.uid).split(':')[0]); return list.filter((x) => x.uid >= lo).map((x) => x.uid); } return list.map((x) => x.uid); },
    async fetchOne(uid) { return { source: list.find((x) => x.uid === Number(uid))?.source }; },
    async logout() {},
  });
  return { factory, log };
}

async function twoAccounts({ gmail = [REPLY(), ALERT], imap = [REPLY()], imapFail = false } = {}) {
  const ctx = await appliedCtx();
  const g = imapFake(gmail);
  const i = imapFake(imap, { fail: imapFail });
  ctx.mailDeps = { imapClientFactory: (o) => (o.host === 'imap.gmail.com' ? g : i).factory(o), passphrase: 'phrase-test' };
  const hub = accountsOf(ctx);
  hub.addImap({ address: 'jeanne@gmail.com', provider: 'gmail', password: 'mdp-appli-1' });
  hub.addImap({ address: 'jeanne@orange.fr', provider: 'orange', password: 'x' });
  return { ctx, hub, g, i };
}
const notifs = (ctx) => fs.readdirSync(ctx.config.outboxDir).filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(path.join(ctx.config.outboxDir, f), 'utf8'));

test('suivi unifié : Gmail + IMAP alimentent la même couche (un message reçu dans deux boîtes n’est traité qu’une fois ; message d’un site d’emploi ignoré ; réponse classée avec prochaine action)', async () => {
  const { ctx, hub } = await twoAccounts();
  assert.deepEqual(mailSources(ctx), { accounts: 2, legacy: false, any: true, legacyKind: 'file' });
  const r = await checkInbox(ctx);
  assert.equal(r.skipped, undefined);
  assert.equal(r.seen, 2, 'réponse (vue dans les deux comptes) + message du site d’emploi');
  assert.equal(r.crossDuplicates, 1);
  assert.equal(r.matched, 1);
  assert.equal(r.accounts.length, 2);
  // réponse : statut, classement, prochaine action, empreinte, compte d'origine
  assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = 1').get().status, 'APPLIED', 'proposé, pas appliqué');
  assert.equal(ctx.db.prepare("SELECT to_status FROM status_suggestions WHERE state = 'pending'").get().to_status, 'INTERVIEW');
  const ev = ctx.db.prepare("SELECT * FROM email_events WHERE direction = 'in'").all();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].category, 'INTERVIEW');
  assert.match(ev[0].next_action, /Confirmer l’entretien en proposant vos disponibilités/);
  assert.match(ev[0].fingerprint, /^[0-9a-f]{40}$/);
  assert.ok(ev[0].account_id);
  assert.match(ctx.db.prepare('SELECT notes FROM applications WHERE job_id = 1').get().notes, /à faire : Confirmer l’entretien/);
  // message d'un site d'emploi : ni offre créée, ni réponse enregistrée
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM job_offers WHERE source LIKE 'alert:%'").get().c, 0);
  // notification : conservée, avec la prochaine action
  const n = notifs(ctx);
  assert.equal(n.length, 1);
  assert.match(n[0], /\[Réponse\] Invitation à un entretien – Groupe Acme/);
  assert.match(n[0], /Prochaine action proposée : Confirmer l’entretien en proposant vos disponibilités/);
  // statistiques existantes : la réponse compte
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM applications WHERE response_at IS NOT NULL').get().c, 1);
  // second passage : incrémental, rien de nouveau, aucune double notification
  const r2 = await checkInbox(ctx);
  assert.equal(r2.seen, 0);
  assert.equal(r2.matched, 0);
  assert.equal(notifs(ctx).length, 1);
  assert.ok(hub.list().every((a) => a.sync && Object.keys(a.sync).length), 'points de reprise enregistrés');
});

test('suivi unifié : le point de reprise n’avance qu’après le traitement ; un compte en erreur n’empêche pas les autres', async () => {
  const { ctx, hub } = await twoAccounts({ imapFail: true });
  const r = await checkInbox(ctx);
  assert.equal(r.matched, 1, 'Gmail traité malgré l’échec de l’IMAP');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /jeanne@orange\.fr/);
  assert.ok(hub.list().find((a) => a.address === 'jeanne@orange.fr').lastError);
  // traitement interrompu : l'état de Gmail ne doit pas avoir avancé
  const { ctx: c2, hub: h2 } = await twoAccounts({ imap: [] });
  c2.logger = { log: () => { throw new Error('panne pendant le traitement'); } };
  await assert.rejects(() => processNewMail(c2));
  assert.deepEqual(h2.list().find((a) => a.address === 'jeanne@gmail.com').sync, {}, 'point de reprise inchangé : aucun message perdu');
});

test('dédoublonnage : Message-ID, puis empreinte seulement si un identifiant manque ; deux vrais messages distincts ne sont pas confondus', async () => {
  const base = { accountId: 'a', provider: 'x', from: 'rh@acme.fr', subject: 'Re: Candidature', receivedAt: '2026-10-05T08:00:10Z', text: 'Bonjour, merci de nous renvoyer votre CV' };
  const a = makeMessage({ ...base, uid: 'gmail:1', messageId: '<id1@acme.fr>' });
  const b = makeMessage({ ...base, uid: 'imap:1', accountId: 'b', messageId: 'id1@acme.fr' }); // même message, autre boîte
  const web = makeMessage({ ...base, uid: 'graph:web:9', accountId: 'w', receivedAt: '2026-10-05T08:00:40Z', messageId: null }); // Outlook Web : pas de Message-ID
  const twin = makeMessage({ ...base, uid: 'gmail:2', messageId: '<id2@acme.fr>' }); // vrai second message au contenu identique
  const d = dedupe([a, b, web, twin]);
  assert.deepEqual(d.messages.map((m) => m.uid), ['gmail:1', 'gmail:2']);
  assert.equal(d.duplicates, 2);
  assert.equal(fingerprintOf({ ...base }), a.fingerprint);
  // base de données : même logique
  const ctx = await appliedCtx();
  const first = await processMessages(ctx, [a]);
  assert.equal(first.matched, 1);
  const again = await processMessages(ctx, [b, web]);
  assert.deepEqual([again.matched, again.duplicates], [0, 2]);
  const second = await processMessages(ctx, [twin]);
  assert.equal(second.matched, 1, 'deux messages distincts de même contenu (identifiants différents) sont conservés');
});

test('connecteurs hérités (Graph / Outlook Web / IMAP .env) : lus comme un compte parmi les autres, dédoublonnés avec les comptes', async () => {
  const ctx = await appliedCtx();
  const g = { kind: 'graph', graph: { get: async () => ({ value: [{ id: 'G1', internetMessageId: '<reply1@acme.fr>', subject: 'Re: Candidature', from: { emailAddress: { address: 'rh@acme.fr', name: 'RH Acme' } }, receivedDateTime: RECENT.toISOString(), body: { contentType: 'text', content: 'Nous souhaitons vous rencontrer pour un entretien.' } }, { id: 'G2', internetMessageId: null, subject: 'Re: Candidature', from: { emailAddress: { address: 'rh@acme.fr', name: 'RH Acme' } }, receivedDateTime: RECENT.toISOString(), body: { contentType: 'text', content: 'Nous souhaitons vous rencontrer pour un entretien.' } }] }) }, real: false, send: async () => ({ real: false }) };
  ctx.mailer = g;
  ctx.mailDeps = { passphrase: 'p' };
  assert.equal(mailSources(ctx).legacy, true);
  const r = await processNewMail(ctx);
  assert.equal(r.seen, 1, 'même message avec et sans Message-ID : un seul');
  assert.equal(r.duplicates, 1);
  assert.equal(r.replies.matched, 1);
  assert.ok(ctx.db.prepare("SELECT value FROM state WHERE key = 'inbox_since'").get(), 'fenêtre du connecteur mémorisée après traitement');
  assert.equal(r.accounts[0].address, 'connecteur optionnel (graph)');
});

test('alertes e-mail retirées : aucune source de recherche, et la boîte n’est pas lue sans candidature envoyée', async () => {
  const { ctx } = await twoAccounts({ gmail: [ALERT], imap: [] });
  assert.ok(!defaultSources(ctx.config).some((s) => s.name === 'alerts'));
  const stats = await collectOffers(ctx, { sources: [] });
  assert.equal(stats.inserted.length, 0);
  const none = await seededCtx({});
  none.mailDeps = ctx.mailDeps;
  accountsOf(none).addImap({ address: 'jeanne@free.fr', provider: 'free', password: 'x' });
  assert.equal((await checkInbox(none)).skipped, true, 'aucune candidature envoyée : rien à suivre, rien n’est lu');
});

test('prochaine action : une suggestion par type de réponse, jamais d’envoi automatique', () => {
  const by = Object.fromEntries(['REFUSAL', 'INTERVIEW', 'AVAILABILITY', 'INFO_REQUEST', 'POSITIVE', 'AUTO_REPLY', 'OTHER'].map((c) => [c, nextActionFor(c)]));
  assert.match(by.REFUSAL.label, /Remercier/);
  assert.equal(by.INTERVIEW.urgency, 'high');
  assert.match(by.INFO_REQUEST.label, /pièces demandées/);
  assert.equal(by.AUTO_REPLY.code, 'none');
  assert.match(nextActionText('INTERVIEW', ['availability']), /disponibilités/);
  assert.equal(nextActionFor('inconnue').code, 'read_and_decide');
  const src = fs.readFileSync('src/mail/next-action.js', 'utf8') + fs.readFileSync('src/mail/tracking.js', 'utf8');
  assert.ok(!/\.send\(|sendMail|mailer\.send/.test(src), 'aucune action automatique');
});

test('web : la fiche d’offre affiche la prochaine action ; la page Sources reflète les comptes', async () => {
  const { ctx } = await twoAccounts({ gmail: [REPLY()], imap: [] });
  await checkInbox(ctx);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { passphrase: 'phrase-test', env: { DATA_DIR: ctx.dir }, envFile: path.join(ctx.dir, '.env') } });
  try {
    const page = await (await fetch(`${srv.url}/offer/1`)).text();
    assert.match(page, /À faire : Confirmer l’entretien/);
    const sites = await (await fetch(`${srv.url}/agregateurs`)).text();
    assert.ok(!sites.includes('id="alertes"'), 'plus de ligne « alertes e-mail »');
    assert.match(await (await fetch(`${srv.url}/comptes`)).text(), /jeanne@gmail\.com/);
  } finally {
    srv.server.close();
  }
});

test('hub : fetchAll avec point de reprise différé', async () => {
  const srv = imapFake([REPLY()]);
  const hub = createAccountHub(buildConfig({ DATA_DIR: (await appliedCtx()).dir }), { imapClientFactory: srv.factory, passphrase: '' });
  const a = hub.addImap({ address: 'jeanne@free.fr', provider: 'free', password: 'x' });
  const [r] = await hub.fetchAll({ deferCommit: true });
  assert.deepEqual(hub.get(a.id).sync, {}, 'rien d’enregistré avant commit');
  r.commit();
  assert.equal(hub.get(a.id).sync.lastUid, 1);
  void createMailer;
});
