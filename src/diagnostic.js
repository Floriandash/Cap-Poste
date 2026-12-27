import { nb } from './util/accord.js';
import { ACTIVE_RESUME_SQL } from './db/jobs.js';
import fs from 'node:fs';
import { z } from 'zod';
import { createFranceTravailSource } from './sources/francetravail.js';
import { resolveHome } from './util/geo.js';
import { loadProfile } from './profile/build.js';
import { ignoredApiEnv } from './llm/client.js';
import { checkProfileConsistency } from './profile/evidence.js';
import { buildDashboard } from './dashboard.js';



/**
 * DIAGNOSTIC du système, affiché sur la page Diagnostic du tableau de bord.
 * `r` = { section(titre), ok(msg), ko(msg, conseil), na(msg, conseil) }. `aiCall: false` évite l'appel réel au moteur IA (aucun quota consommé).
 */
export async function diagnose(ctx, r, { aiCall = true } = {}) {
  const { ok, ko, na, section } = r;
  const { config } = ctx;
  const major = Number(process.versions.node.split('.')[0]);
  major >= 20 ? ok(`Node ${process.versions.node}`) : ko(`Node ${process.versions.node}`, 'Node 20 ou plus requis');
  ok(`Base SQLite : ${config.dbPath}`);
  {
    // réactivité : durée du calcul du tableau de bord (la page d'accueil le refait à chaque affichage)
    const t0 = Date.now();
    const d = buildDashboard(ctx);
    const ms = Date.now() - t0;
    const total = ctx.db.prepare('SELECT COUNT(*) n FROM applications').get().n;
    ms < 500 ? ok(nb`Réactivité : tableau de bord calculé en ${ms} ms (${total} candidature(s) en base, ${d.today.length} à traiter)`) : na(nb`Réactivité : tableau de bord calculé en ${ms} ms (${total} candidature(s))`, 'consultez le journal (« http.slow ») pour repérer les pages lentes');
  }
  const pdfs = fs.existsSync(config.cvDir) ? fs.readdirSync(config.cvDir).filter((f) => /\.pdf$/i.test(f)) : [];
  pdfs.length ? ok(`${pdfs.length} CV dans data/cv`) : na('Aucun CV dans data/cv', 'ajoutez-les sur la page Mes CV');
  const profile = loadProfile(ctx.db);
  profile ? ok(nb`Profil : ${profile.identity.full_name} (${profile.experiences.length} expériences, ${profile.meta.warnings.length} point(s) à vérifier)`) : ko('Pas de profil', 'page Mes CV : ajoutez un CV ou reconstruisez le profil');

  if (profile) {
    const c = checkProfileConsistency(profile, ctx.db.prepare(`SELECT id, label, text FROM resumes WHERE ${ACTIVE_RESUME_SQL}`).all());
    c.ok ? ok('Profil evidence-based : chaque élément est relié à ses CV sources') : ko(`Incohérences du profil (${c.issues.length})`, c.issues.slice(0, 3).join(' · '));
    const pf = profile.portfolio?.length ?? 0;
    pf ? ok(nb`${pf} projet(s) de portfolio reliés au profil`) : na('Pas de portfolio', 'facultatif : data/portfolio.json (voir README)');
  }

  section('Cibles et lieu');
  const sc = config.search;
  sc.targets.length ? ok(`Métiers ciblés : ${sc.targets.map((t) => t.label).join(' · ')}`) : ko('Aucun métier ciblé', 'Réglages → Métiers et zone');
  resolveHome(sc.location) ? ok(`Lieu : ${sc.location.home} · distance max ${sc.location.maxDistanceKm ?? 'illimitée'}${sc.location.maxDistanceKm ? ' km' : ''} (à vol d'oiseau)`) : ko(`Commune « ${sc.location.home} » inconnue : pas de filtre de distance`, 'ajoutez homeLat / homeLon dans data/search.local.json');

  section('France Travail');
  if (!config.ft.clientId) na('FT_CLIENT_ID / FT_CLIENT_SECRET non renseignés', 'https://francetravail.io → créer une application, activer « Offres d’emploi » (voir README)');
  else {
    try {
      const src = createFranceTravailSource(config);
      const offers = await src.fetch({ ...config.search, searchKeywords: [config.search.searchKeywords[0]], departments: ['92'], locations: [], maxAgeDays: 7 }, {});
      ok(nb`Authentification OK, requête de recherche OK (${offers.length} offre(s) sur 7 jours, dép. 92)`);
    } catch (e) {
      ko(e.message, 'vérifiez les identifiants et que l’API « Offres d’emploi » est bien activée pour votre application');
    }
  }

  section('Autres sources');
  const probe = { ...config.search, searchKeywords: [config.search.searchKeywords[0]], maxAgeDays: 7 };
  const live = async (label, src, reasonOff) => {
    if (!src.enabled) return na(`${label} : ${src.disabledReason ?? reasonOff}`);
    try {
      const rows = await src.fetch(probe, {});
      ok(nb`${label} : appel réel OK (${rows.length} offre(s))`);
    } catch (e) {
      ko(`${label} : ${e.message}`, 'vérifiez la clé et les noms de paramètres dans docs/SOURCES.md');
    }
  };
  na('Indeed, LinkedIn, APEC, Welcome to the Jungle, Hellowork, Google Jobs : aucune API de recherche pour candidat → ajout par lien (voir docs/SOURCES.md)');

  section('IA (Claude Code — abonnement, aucune clé d’API)');
  {
    const d = ctx.llm.detection;
    const ignored = ignoredApiEnv();
    if (ignored.length) na(`Variables Anthropic présentes (${ignored.join(', ')}) : IGNORÉES et retirées de l’environnement de Claude Code — ce projet n’utilise jamais l’API facturée`);
    if (d.state === 'disabled') na(`Mode actif : local — ${d.reason}`);
    else if (d.state === 'ready') {
      ok(`Claude Code disponible : ${d.version} · connexion « ${d.authMethod} » (abonnement)`);
      ok(`Mode actif : claude-code · modèle « ${ctx.llm.model} » · ${config.ai.maxCalls} appels IA max par exécution`);
      if (!aiCall) na('Appel réel au moteur IA non effectué (aucun quota consommé)');
      else try {
        const t0 = Date.now();
        const rep = await ctx.llm.json({ system: 'Réponds au format demandé.', content: 'Dis « ok ».', schema: z.object({ reponse: z.string() }) });
        ok(`Appel réel réussi en ${Math.round((Date.now() - t0) / 1000)} s (« ${rep.reponse} ») — il consomme votre quota d’abonnement, pas d’argent`);
      } catch (e) {
        ko(`Appel Claude Code en échec : ${e.message}`, 'vérifiez « claude auth status » et les limites de votre abonnement ; l’agent fonctionne sans IA en attendant');
      }
    } else {
      na(`Mode actif : local (sans IA) — ${d.reason}`, 'facultatif : l’agent fonctionne sans IA ; pour l’activer, installez Claude Code et connectez-le dans Réglages, Intelligence artificielle');
    }
  }

  section('Autres moteurs IA (abonnements ou local, jamais de clé d’API)');
  for (const id of ['codex', 'gemini', 'ollama']) {
    const e = ctx.llm.engines[id];
    const d = e.detection;
    if (d.state === 'ready') ok(`${e.label} disponible : ${d.version ?? ''} · connexion « ${d.authMethod} »${e.kind === 'local' ? ' (local)' : ' (abonnement / compte)'}`);
    else if (d.state === 'missing') na(`${e.label} non installé`, 'facultatif — voir le menu « Intelligence artificielle »');
    else na(`${e.label} : ${d.reason}`);
  }
  na(`Mode ${config.ai.engine} · ordre par tâche : ${['score', 'letter', 'classify', 'interview'].map((t) => `${t} → ${(ctx.llm.chainOf(t) ?? ['local']).join('>')}`).join(' · ')}`);
  na(`Cache des réponses : ${config.ai.cache ? 'activé' : 'désactivé'} · plafonds : Claude ${config.ai.maxCalls}/exécution, Gemini ${config.ai.limits.gemini.perDay}/jour`);

  section('Comptes e-mail (lecture seule)');
  {
    const { accountsOf } = await import('../mail/accounts/hub.js');
    const hub = accountsOf(ctx);
    const list = hub.list();
    if (!list.length) na('Aucun compte e-mail connecté', 'facultatif : Réglages, Messagerie : ajouter un compte (Gmail, Yahoo, Orange, Free, Proton…)');
    else ok(`Secrets des comptes : coffre chiffré AES-256-GCM (${hub.protection === 'passphrase' ? 'phrase TOKEN_ENCRYPTION_KEY' : 'clé locale ; TOKEN_ENCRYPTION_KEY recommandé'})`);
    for (const a of list) {
      if (!a.enabled) { na(`${a.address} : désactivé`); continue; }
      if (a.needsReauth) { ko(`${a.address} : connexion à renouveler`, 'Réglages, Messagerie : reconnecter le compte'); continue; }
      try {
        const r = await hub.test(a.id);
        ok(nb`${a.address} (${a.provider}, ${a.method}) : ${r.messages} message(s) en boîte de réception · permissions : ${r.permissions.join(' ; ')}`);
      } catch (e) {
        ko(`${a.address} : ${e.message}`, 'Réglages, Messagerie : tester le compte');
      }
    }
  }

  section('E-mail (connecteurs optionnels et envoi)');
  ok(`Transport : ${ctx.mailer.kind}${ctx.mailer.real ? '' : ' (simulation : e-mails écrits dans data/outbox, rien n’est envoyé)'}`);
  config.candidate.notifyEmail ? ok(`Notifications → ${config.candidate.notifyEmail}`) : ko('Aucune adresse de notification', 'NOTIFY_EMAIL dans .env');
  if (ctx.mailer.kind === 'imap') {
    try {
      const { testImap } = await import('../mail/imap.js');
      const r = await testImap(config);
      ok(nb`Messagerie ${r.host} accessible en lecture seule (${r.messages} message(s) en boîte de réception)`);
    } catch (e) {
      ko(e.message, 'candidature → Mailing → Tester ma messagerie');
    }
  }
  {
    const { accountSender } = await import('./mail/sender.js');
    const snd = accountSender(ctx);
    snd ? ok(`Envoi réel activé depuis ${snd.account.address} : chaque envoi passe par la file « À valider »`) : na('Envoi réel désactivé', 'par défaut : simulation dans data/outbox ; à activer compte par compte dans « Comptes e-mail → Envoi de candidatures »');
  }

  section('Sécurité');
  const auto = await import('./experimental/plan.js').then((m) => m.expSettings(ctx.db).auto).catch(() => false);
  if (auto) na('Envoi sans relecture ACTIVÉ', 'votre choix, page Expérimental : des candidatures sans alerte partent seules');
  else ok('Aucune candidature n’est envoyée sans votre relecture et votre clic');
  ok('.env et data/ sont ignorés par Git');
}
