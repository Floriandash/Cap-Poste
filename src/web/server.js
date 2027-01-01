import { nb } from '../util/accord.js';
import { looksLikeEmail } from '../util/text.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import * as V from './views.js';
import { freshnessRank } from '../freshness.js';
import { cockpitData } from '../cockpit.js';
import { html } from './html.js';
import { buildManualOffer } from '../sources/manual.js';
import { saveOffer, mergeDuplicate } from '../db/jobs.js';
import { enrichOne, readInBrowser, applyAd, adFromText } from '../sources/ad-reader.js';
import { findDuplicate } from '../matching/dedupe.js';
import { scorePending } from '../matching/index.js';
import { loadProfile } from '../profile/build.js';
import { eraseAllPersonalData } from '../maintenance/erase.js';
import { purgeUnsentForRemovedTargets } from '../maintenance/targets.js';
import { lookbackDays, saveLookbackDays } from '../mail/settings.js';
import { exportBackup, importBackup } from '../maintenance/backup.js';
import { setIdentity, setHeadline, addItem, removeItem, loadManual, hideItem, unhideItem } from '../profile/manual.js';
import { safeJson, ACTIVE_RESUME_SQL } from '../db/jobs.js';
import { findUnsupportedClaims } from '../matching/guard.js';
import * as A from '../applications.js';
import { registerSuiviRoutes, safeBack } from './routes-suivi.js';
import { registerFicheRoutes, dossierData } from './routes-fiche.js';
import { registerReponsesRoutes, recentReplies, sentApplications } from './routes-reponses.js';
import { registerOrganisationRoutes } from './routes-organisation.js';
import { registerRechercheRoutes } from './routes-recherche.js';
import { registerPlanificationRoutes } from './routes-planification.js';
import { registerEvidenceRoutes } from './routes-evidence.js';
import { registerIntakeRoutes } from './routes-intake.js';
import { notificationCount } from '../notifications.js';
import { ensureOfferReady, offerReadiness } from '../offer-details.js';
import { agendaEvents, agendaFile, AGENDA_TYPES } from '../agenda.js';
import { trackerState, calendarLinks, csvDocument, CONTACT_COLUMNS } from '../tracking.js';
import { runSearchPipeline } from '../pipeline.js';
import { buildDashboard } from '../dashboard.js';
import { periodOf } from '../period.js';
import { icon } from './icons.js';
import { registerEntreprisesRoutes } from './routes-entreprises.js';
import { robotCard } from './views-entreprises.js';
import { atsReport } from '../documents/ats-view.js';
import { countSearchResetOffers, resetSearchOffers } from '../maintenance/scope.js';
import { buildBrief } from '../brief.js';
import { registerAnalyseRoutes } from './routes-analyse.js';
import { isStage } from '../interview-stages.js';
import { getInterviewNotes, saveInterviewNotes } from '../organisation.js';
import { generateInterviewPrep, loadInterviewPrep, practiceAnswer } from '../interview.js';
import { exportAllApplications, exportableJobIds } from '../documents/export-all.js';
import { filterByPrimaryTarget, targetIdsOf } from '../matching/offer-targets.js';
import { suggestionsFor, applyReview, effectiveHeadline, cvFacts } from '../documents/cv-review.js';
import { TAXONOMY } from '../profile/taxonomy.js';
import { reorderTargets } from '../search-config.js';
import { draftModelFor } from '../documents/letter-model-gen.js';
import { cleanClosedOffers } from '../triage.js';
import { suggestTargets, suggestRelatedTitles, slug } from '../profile/suggest.js';
import { completeOffer } from '../db/jobs.js';
import { ORIGINS, originOf, originLabel } from '../sources/labels.js';
import { lastHealth } from '../health.js';
import { createUpdateManager, cachedUpdateInfo } from '../launcher/web-update.js';
import { resetAsyncDetection, settleDetections } from '../llm/detect-async.js';
import { loadTiming, recordTiming } from '../search-eta.js';
import { onboardingState, finishOnboarding } from '../onboarding.js';
import { saveLocalSettings, loadSearchConfig } from '../search-config.js';
import { resolveHome, COMMUNES } from '../util/geo.js';
import path from 'node:path';
import { ROOT, buildConfig } from '../config.js';
import { createMailer } from '../mail/index.js';
import { mailingState } from '../mail/state.js';
import { PROVIDERS, providerForEmail, testImap } from '../mail/imap.js';
import { accountsOf, AccountError } from '../mail/accounts/hub.js';
import { createDraftInMailbox, draftEmlFile } from '../apply.js';
import { matchSentToOffers } from '../sent-matching.js';
import { getUi, setUi } from '../ui-state.js';
import { registerReviewRoutes } from './routes-review.js';
import { registerExperimentalRoutes } from './routes-experimental.js';
import { registerPhoneRoutes } from './routes-phone.js';
import { computerPage, pairPage } from './views-phone.js';
import { computerOnly, createPhoneAccess, phoneSettings } from '../phone/access.js';
import { expSettings } from '../experimental/plan.js';
import { editSuggestions, decideEditRule, removeAvoidPhrase } from '../documents/edit-learning.js';
import { cachedAnalysis } from '../analysis/offer-analysis.js';
import { selectEvidence, listEvidence, profileCounts } from '../evidence/bank.js';
import { loadSchedule } from '../search-schedule.js';
import { sentBanner } from './views-suivi.js';
import { ENGINE_IDS, isEngineEnabled } from '../llm/routing.js';
import { repairGarbledLetters, prepareDocuments, hasPersonalModel, regenerateEmail } from '../documents/prepare.js';
import { decideSuggestion, loadSuggestions } from '../documents/letter-info.js';
import { multipartMiddleware } from './multipart.js';
import { senderCity, loadLetterInfo, saveLetterInfo, infoNotes, genderOf, GENDERS, INFO_FIELDS } from '../documents/letter-info.js';
import { letterDocx } from '../documents/docx.js';
import { frDate } from '../documents/render.js';
import { companyKnown, roleOf } from '../documents/letter.js';
import { naturalCompany, naturalRole, safeHttpUrl } from '../util/text.js';
import * as Lib from '../documents/library.js';
import { generateLetterModel } from '../documents/letter-model-gen.js';
import { ingestModel } from '../documents/model-import.js';
import { useVersion } from '../documents/letter-versions.js';
import { importLinkedin, loadLinkedin, clearLinkedin, saveLinkedin } from '../profile/linkedin.js';
import { connectLinkedin, syncLinkedinProfile, linkedinWebConnected, linkedinWebInfo, forgetLinkedinWeb } from '../profile/linkedin-web.js';
import { loadLetterStyle, letterFiles, saveTemplate, STARTER_TEMPLATE } from '../documents/letter-style.js';
import { buildDocx } from '../documents/docx.js';
import { canUse, engineNames } from '../llm/util.js';
import { parseFeedInput, probeFeed, feedsOf, FEED_PRESETS } from '../sources/feed-admin.js';
import { WEBMAIL, BROWSER_READERS, APP_PASSWORD, APP_PASSWORD_NOTE, METHODS } from '../mail/accounts/connect.js';
import { ENGINE_NAMES } from '../llm/info.js';
import { PROVIDERS as ACC_PROVIDERS, SECURITY_MODES } from '../mail/accounts/providers.js';
import { checkWebSession, forgetWebSession, connectWebSession, webSessionInfo } from '../mail/outlook-web.js';
import { setEnvValues } from '../envfile.js';
import { JOB_APIS, JOBSPY, JOBSPY_SITES, SCRAPERS, sitesView, probeScraper, probeJobApi, aggregatorsSummary, limitValue } from '../sources/catalog.js';
import { detectJobspy, installJobspy, resetJobspyDetection } from '../sources/jobspy.js';
import { arrangeCv, renderCvPdf, renderLetterPdf } from '../documents/render.js';
import { sendSettings } from '../sending/queue.js';
import { registerSitesRoutes } from './routes-sites.js';
import { backgroundPill, doneText, searchState, sourcesDetail } from './views-search-status.js';
import { browserReads } from '../sources/boards.js';
import { BROWSER_SITES } from '../sources/site-browser.js';
import { careerPagesOf } from '../sources/career-pages.js';
import { homeOffers, setKept } from '../offers-list.js';
import { quietDays, quietLabel, tendTracking } from '../nouvelles.js';
import { goalProgress, readGoal, saveGoal, GOAL_PERIODS } from '../goal.js';
import { registerOffresRoutes } from './routes-offres.js';
import { registerMaintenanceRoutes } from './routes-maintenance.js';
import { registerAiRoutes } from './routes-ia.js';
import { isLocalUrl, redirectLocal } from './redirect.js';

// Toutes les offres : lignes légères pour filtrer et compter, puis détail (données brutes) des seules offres de la page affichée

/**
 * Interface locale. Sécurité : écoute sur 127.0.0.1 (le téléphone a son propre accès, voir src/phone/access.js), vérification de l'en-tête Host (anti DNS-rebinding),
 * jeton CSRF sur tous les POST, CSP stricte, échappement systématique du contenu des offres.
 * `hooks` : points d'extension pour la préparation des documents (phase 5) et l'envoi (phase 6).
 */
/** Identifiant unique d'un nouveau métier, à partir de son nom. */
function uniqueMetierId(label, existing) {
  const base = slug(label);
  let id = base;
  let n = 2;
  while (existing.some((t) => t.id === id)) id = `${base}-${n++}`;
  return id;
}

/** Message d'import : combien d'éléments étaient déjà dans le profil (une seule version gardée). */
function duplicatesNote(db) {
  const d = loadProfile(db)?.duplicates;
  const n = d ? d.experiences + d.education : 0;
  return n ? nb` ${n} élément(s) déjà présent(s) dans votre profil : une seule version est gardée (la plus complète, voir Profil).` : ' Aucun doublon avec votre profil.';
}
export function createApp(ctx, { csrfToken = crypto.randomBytes(24).toString('hex'), hooks = {}, port = ctx.config.port, outlook = {}, mailing = {}, aggregators = {}, ai = {}, search = {}, updater: updaterOverride = null, restart = null, root: appRoot = null } = {}) {
  const { db, config } = ctx;
  const app = express();
  app.disable('x-powered-by');
  const secureHeaders = (res) => res.set({
    'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data:; frame-src 'self'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'; manifest-src 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  // garde-fou contre les rafales (boucle folle, page d'un autre site qui bombarde l'application) : très au-dessus d'un usage normal
  app.use(rateLimit({ windowMs: 60_000, limit: 1200, standardHeaders: false, legacyHeaders: false, validate: { xForwardedForHeader: false }, message: 'Trop de demandes d’un coup. Patientez une minute, puis actualisez la page.' }));
  // téléphone (accès séparé, éteint par défaut) : contrôle d'entrée AVANT tout le reste, y compris la lecture des formulaires
  if (ctx.phone) app.use(ctx.phone.gate({ pairPage, computerPage, headers: secureHeaders }));
  // une page actualisée (navigation GET vers une page, pas les ressources ni le suivi) déclenche, au plus toutes les 10 minutes,
  // une vérification de mise à jour EN ARRIÈRE-PLAN : aucun impact sur la durée de la page
  app.use((req, _res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/static') && req.path !== '/maj/etat') ctx.updateWatch?.touch?.();
    next();
  });
  // requêtes lentes (> 300 ms) : consignées dans le journal pour repérer ce qui ralentit l'interface
  app.use((req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (ms > 300 && !req.path.startsWith('/static')) ctx.logger?.log({ source: 'web', action: 'http.slow', result: `${req.method} ${req.path} : ${Math.round(ms)} ms` });
    });
    next();
  });
  app.use((req, res, next) => {
    const host = String(req.headers.host ?? '').toLowerCase();
    if (!req.phone && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return res.status(403).send('Hôte non autorisé');
    secureHeaders(res);
    next();
  });
  app.use(multipartMiddleware());
  app.use(express.urlencoded({ extended: false, limit: '300kb' }));
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    if (req.path === '/importer-annonce') return next(); // aperçu seul (marque-page d'un autre site) : rien n'est enregistré avant validation ici, avec jeton
    if (req.body?._csrf !== csrfToken) return res.status(403).send('Jeton CSRF invalide');
    next();
  });

  const csrf = csrfToken;
  const back = (res, path, msg, err = false) => {
    const [base, hash] = path.split('#'); // l'ancre vient APRÈS la requête (sinon le message ne serait jamais reçu par le serveur)
    if (!isLocalUrl(base)) return res.redirect('/'); // toujours une page de l'application, jamais un autre site
    redirectLocal(res, `${base}${base.includes('?') ? '&' : '?'}${err ? 'err' : 'msg'}=${encodeURIComponent(msg)}${hash ? `#${hash}` : ''}`);
  };
  const flash = (req) => ({ msg: req.query.msg || req.query.err || null, err: Boolean(req.query.err) });
  const idOf = (req) => Number(req.params.id);
  const wrap = (fn) => async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (e) {
      if (e instanceof A.WorkflowError) return back(res, req.params.id ? `/offer/${req.params.id}` : '/', e.message, true);
      next(e);
    }
  };
  const needOffer = (req, res) => {
    const full = A.getFull(db, idOf(req));
    if (!full) res.status(404).send(V.layout({ title: 'Introuvable', body: html`<h1>Offre introuvable</h1><a href="/">Retour</a>` }).toString());
    return full;
  };
  const cfg = { scoreGood: config.scoreGood, scoreReview: config.scoreReview };
  // fenêtre « nouvelle version » : affichée sur toutes les pages tant qu'une mise à jour est disponible, sauf « Plus tard » (4 h)
  let popupSnoozeUntil = 0;
  const updatePopup = (path) => {
    try {
      if (path === '/maj' || path.startsWith('/maj/') || Date.now() < popupSnoozeUntil) return '';
      const u = cachedUpdateInfo(appRoot ?? ROOT, config.dataDir);
      if (u.state !== 'available') return '';
      return html`<div class="uppop" role="dialog" aria-modal="true" aria-labelledby="uppop-t"><div class="box"><h2 id="uppop-t">${icon('up')} Nouvelle version disponible</h2><p>${u.incoming && u.incoming !== u.current ? `Version ${u.incoming}` : 'Une mise à jour'} (${u.behind} nouveauté${u.behind > 1 ? 's' : ''}) corrige et améliore l'application. Vos données ne sont jamais touchées ; l'application redémarre toute seule.</p>
<div class="actions">${V.postForm('/maj/lancer', csrf, html`<input type="hidden" name="action" value="update"><button class="primary">${icon('up')} Passer à la nouvelle version</button>`)}${V.postForm('/maj/plus-tard', csrf, html`<button>Plus tard</button>`)}</div></div></div>`.toString();
    } catch {
      return '';
    }
  };
  app.post('/maj/plus-tard', (req, res) => { popupSnoozeUntil = Date.now() + 4 * 3600_000; redirectLocal(res, req.get('referer') ? new URL(req.get('referer')).pathname : '/', 303); });
  const updateBadge = () => {
    try {
      const u = cachedUpdateInfo(appRoot ?? ROOT, config.dataDir);
      if (u.state === 'available') return html`<a class="upd-red" href="/maj" title="Cliquez pour mettre à jour">${icon('up')} Mise à jour disponible${u.incoming && u.incoming !== u.current ? ` (${u.incoming})` : ''}, ${u.behind} nouveauté${u.behind > 1 ? 's' : ''} · Mettre à jour</a>`.toString();
    } catch { /* la barre du haut reste affichée sans la pastille */ }
    return '';
  };
  // numéro de version : discret, en bas de page (la barre du haut ne signale qu'une mise à jour disponible)
  const versionNote = () => {
    try {
      const u = cachedUpdateInfo(appRoot ?? ROOT, config.dataDir);
      if (u.state === 'latest') return html`<a class="upd-green" href="/maj">✓ Version ${u.current}, à jour</a>`.toString();
      return html`<a class="upd-none" href="/maj">Version ${u.current ?? V.APP_VERSION}</a>`.toString();
    } catch {
      return `Version ${V.APP_VERSION}`;
    }
  };
  // page courante : le lien correspondant de la barre de navigation est mis en évidence (aria-current)
  // raccourcis clavier (j / k / Entrée / ?) sur le tableau de bord et la liste : un petit script à nonce, propre à ces pages
  const KEYS_PATHS = ['/', '/all'];
  // pages qui dépendent d'une entrée du menu principal (surbrillance par préfixe)
  const NAV_PREFIXES = [['/a-valider', '/candidatures'], ['/reponses', '/candidatures'], ['/calendrier', '/candidatures'], ['/suivi', '/candidatures'], ['/kanban', '/candidatures'], ['/candidature', '/candidatures'], ['/marche-cache', '/all'], ['/organisation', '/organisation'], ['/swipe', '/all'], ['/documents', '/profile'], ['/profil-candidature', '/profile'], ['/reglages', '/reglages'], ['/telephone', '/reglages']];
  const KEYS_JS = `(function(){var help=null,idx=-1;function rows(){return Array.prototype.slice.call(document.querySelectorAll('.card.job, .card.today, .offer-row'));}function typing(e){var t=e.target;return !!t&&(/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)||t.isContentEditable);}function focusRow(i){var r=rows();if(!r.length)return;idx=(i+r.length)%r.length;r.forEach(function(x){x.classList.remove('kb-on');});r[idx].classList.add('kb-on');r[idx].scrollIntoView({block:'nearest'});if(r[idx].dataset.offer&&document.querySelector('.offer-side'))r[idx].dispatchEvent(new CustomEvent('offer-focus',{bubbles:true}));}function toggleHelp(){if(!help){help=document.createElement('div');help.setAttribute('role','dialog');help.className='kb-help';help.innerHTML='<b>Raccourcis</b><br>j / k : offre suivante / précédente<br>Entrée : ouvrir l’offre sélectionnée<br>? : afficher ou masquer cette aide<br><small>Aucune touche n’approuve ni n’envoie.</small>';document.body.appendChild(help);}help.hidden=!help.hidden;}document.addEventListener('keydown',function(e){if(e.ctrlKey||e.metaKey||e.altKey||typing(e))return;var on=rows().findIndex(function(x){return x.classList.contains('on');});if(on>=0&&(e.key==='j'||e.key==='k'))idx=on;if(e.key==='j'){focusRow(idx+1);e.preventDefault();}else if(e.key==='k'){focusRow(idx<0?0:idx-1);e.preventDefault();}else if(e.key==='Enter'&&idx>=0){var r=rows()[idx];var a=r&&(r.querySelector('h3 a')||r);if(a){location.href=a.href;}}else if(e.key==='?'){toggleHelp();}});})();`;
  const CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' https: data:; frame-src 'self'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'; manifest-src 'self'";
  // pages qui chargent /static/app.js : même politique, plus les scripts de ce serveur et les requêtes vers lui-même (jamais de script en ligne)
  const allowAppJs = (res) => res.set('Content-Security-Policy', `${CSP}; script-src 'self'; connect-src 'self'`);
  // affichage : « système » par défaut (aucun cookie : le navigateur suit l'ordinateur), ou nuit / jour choisi, mémorisé dans un cookie (sans script)
  const themeOf = (req) => { const m = /(?:^|;\s*)theme=(dark|light)(?:;|$)/.exec(String(req?.headers?.cookie ?? '')); return m ? m[1] : null; };
  // bouton de bascule : ne propose que le mode OPPOSÉ à celui affiché (CSS, sans script) ; masqué si un seul mode a été choisi dans Réglages
  const themeButtonOn = (req) => !/(?:^|;\s*)themebtn=off(?:;|$)/.test(String(req?.headers?.cookie ?? ''));
  // pages à lignes repliées : le petit script commun ouvre la ligne visée par l'adresse (#flux, #jobspy…)
  app.use(['/settings', '/agregateurs', '/ia', '/diagnostic', '/analytics'], (req, res, next) => { if (req.method === 'GET') res.locals.appJs = true; next(); });
  // entretien du suivi (contacts écrits dans les annonces, candidatures sans nouvelles) : local, et jamais bloquant pour la page
  app.use((req, res, next) => {
    if (req.method === 'GET' && ['/', '/candidatures', '/notifications', '/analytics', '/organisation'].includes(req.path)) try { tendTracking(ctx); } catch (e) { ctx.logger?.log({ source: 'suivi', action: 'suivi.entretien', result: 'échec', error: e }); }
    next();
  });
  const FOOT_PROMISE = "Rien n'est envoyé sans votre validation."; // pied de page : ne doit pas mentir quand l'option « sans relecture » est activée
  const send = (res, view) => {
    const cur = String(res.req?.path ?? '');
    let out = view.toString();
    // bandeau optionnel (candidatures envoyées hors de l'outil), placé au-dessus des vues de la page Candidatures
    if (res.locals?.banner) out = out.replace(/<nav class="utabs"[\s\S]*?<\/nav>/, (nav) => `${nav}${res.locals.banner}`);
    const theme = themeOf(res.req);
    if (theme) out = out.replace('<html lang="fr">', `<html lang="fr" data-theme="${theme}">`);
    if (KEYS_PATHS.includes(cur)) {
      const nonce = crypto.randomBytes(12).toString('base64');
      res.set('Content-Security-Policy', `${CSP}; script-src 'nonce-${nonce}'${res.locals?.appJs ? " 'self'; connect-src 'self'" : ''}`);
      out = out.replace('</body>', `<script nonce="${nonce}">${KEYS_JS}</script></body>`);
    }
    if (res.locals?.appJs) {
      if (!KEYS_PATHS.includes(cur)) allowAppJs(res);
      out = out.replace('</body>', '<script src="/static/app.js"></script></body>');
    }
    // entrée du menu à mettre en évidence : la page elle-même, ou l'entrée dont elle dépend (suivi, fiche, calendrier → Candidatures)
    const navHome = res.locals?.nav ?? NAV_PREFIXES.find(([p]) => cur === p || cur.startsWith(`${p}/`))?.[1] ?? cur;
    if (navHome) out = out.replace(`<a href="${navHome}" title=`, `<a href="${navHome}" class="on" aria-current="page" title=`);
    if (V.MENU_PATHS.includes(cur)) out = out.replace('<a href="/reglages" title=', '<a href="/reglages" class="on" aria-current="page" title=');  // la page courante est un sous-réglage
    // pastille de mise à jour (rouge : disponible ; vert : à jour), d'après le cache quotidien : aucun réseau pendant la requête
    // bouton d'affichage dans la barre du haut, à côté de la version : le même sur toutes les pages
    const themeBtn = themeButtonOn(res.req) ? `<a class="theme-btn theme-to-dark" href="/theme/dark" title="Passer en mode nuit">${icon('moon')} Nuit</a><a class="theme-btn theme-to-light" href="/theme/light" title="Passer en mode jour">${icon('sun')} Jour</a>` : '';
    const badge = res.req.phone ? '' : String(updateBadge()); // la mise à jour se fait sur l'ordinateur
    if (expSettings(db).auto) out = out.replace(FOOT_PROMISE, 'Envoi sans relecture activé (Réglages, Expérimental).');
    let notif = 0;
    try { notif = notificationCount(db); } catch { /* le compteur est facultatif */ }
    const brand = `<a class="brand" href="/" title="Accueil"${cur === '/' ? ' aria-current="page"' : ''}><img src="/icon.svg" alt="" width="26" height="26"><span>Cap Poste</span></a>`;
    const tools = `<form class="gsearch" method="get" action="/recherche-globale" role="search"><input type="search" name="q" placeholder="Rechercher…" aria-label="Recherche globale" maxlength="100"></form><a class="bell" href="/notifications" title="Notifications" aria-label="Notifications${notif ? ` : ${notif} urgente${notif > 1 ? 's' : ''}` : ''}">${icon('bell')}${notif ? `<span class="badge">${notif > 9 ? '9+' : notif}</span>` : ''}</a>`;
    out = out.replace('<!--update-badge-->', `<div class="updbar">${brand}${badge}${tools}${themeBtn}</div>`).replace(/<!--version-->[\s\S]*?<!--\/version-->/, res.req.phone ? `Version ${V.APP_VERSION}` : versionNote()).replace('<!--update-popup-->', res.req.phone ? '' : updatePopup(cur));
    if (res.req.phone) out = out.replace('Vos données restent sur cette machine.', 'Vos données restent sur votre ordinateur.');
    res.type('html').send(withBackground(res, cur, out));
  };

  // — Tâches de fond (recherche, lecture dans le navigateur) : suivies sur toutes les pages, sans rechargement
  const RESULT_PAGES = ['/']; // page qui montre déjà la progression et le résultat
  const backgroundPillOf = (cur) => {
    const reading = siteReading();
    if (searchJob.state === 'running') return RESULT_PAGES.includes(cur) ? null : { ...(({ percent }) => ({ percent, text: `Recherche ${percent} %` }))(searchState(searchJob, loadTiming(db))) };
    if (reading.state === 'running') return [...RESULT_PAGES, '/agregateurs'].includes(cur) ? null : { text: 'Lecture dans votre navigateur…', href: '/agregateurs#sites' };
    // fin : annoncée une seule fois (la page qui affiche le résultat vaut annonce)
    if (['done', 'error'].includes(searchJob.state) && !searchJob.seen) {
      searchJob.seen = true;
      return RESULT_PAGES.includes(cur) ? null : { text: doneText(searchJob), done: true, bad: searchJob.state === 'error' };
    }
    if (['done', 'error'].includes(reading.state) && !reading.seen) {
      reading.seen = true;
      return [...RESULT_PAGES, '/agregateurs'].includes(cur) ? null : { text: 'Lecture terminée : voir le résultat', href: '/agregateurs#sites', done: true, bad: reading.state === 'error' };
    }
    return null;
  };
  /** Ajoute la pastille et son script. La politique de sécurité de la page est seulement élargie aux scripts de ce serveur. */
  const withBackground = (res, cur, out) => {
    if (res.statusCode !== 200 || cur === '/maj') return out;
    const pill = backgroundPillOf(cur);
    const live = searchJob.state === 'running' || siteReading().state === 'running';
    if (!pill && !live) return out;
    if (live) {
      const csp = String(res.get('Content-Security-Policy') ?? CSP);
      const allow = (policy, name) => (policy.includes(`${name} `) ? (new RegExp(`${name} [^;]*'self'`).test(policy) ? policy : policy.replace(`${name} `, `${name} 'self' `)) : `${policy}; ${name} 'self'`);
      res.set('Content-Security-Policy', allow(allow(csp, 'script-src'), 'connect-src'));
    }
    return out.replace(/<\/body>(?![\s\S]*<\/body>)/, () => `${pill ? backgroundPill(pill) : ''}${live ? '<script src="/static/search.js"></script>' : ''}</body>`);
  };
  app.get('/recherche/etat', (req, res) => {
    const reading = siteReading();
    const running = searchJob.state === 'running';
    const active = running || reading.state === 'running';
    res.set('Cache-Control', 'no-store');
    if (active) {
      const s = running ? searchState(searchJob, loadTiming(db)) : {};
      return res.json({ active, running, percent: s.percent, line: s.line, eta: s.eta, detail: running ? String(sourcesDetail(searchJob)) : undefined, reading: reading.state === 'running' ? reading.message : undefined, pill: running ? `Recherche ${s.percent} %` : 'Lecture dans votre navigateur…' });
    }
    // la page qui interroge affiche la fin : inutile de l'annoncer une seconde fois sur la suivante
    const last = reading.state !== 'idle' && !reading.seen ? reading : null;
    if (last) last.seen = true; else searchJob.seen = true;
    res.json({ active, running, pill: last ? 'Lecture terminée : voir le résultat' : searchJob.state === 'cancelled' ? 'Recherche annulée' : doneText(searchJob), href: last ? '/agregateurs#sites' : '/', bad: (last ?? searchJob).state === 'error' });
  });

  app.get('/static/style.css', (_req, res) => res.type('css').send(V.CSS));
  // polices et icônes : fichiers de l'application (aucun service extérieur), gardés par le navigateur
  const asset = (dir, ext) => (req, res) => {
    const f = String(req.params.name);
    if (!new RegExp(`^[a-z0-9-]+\\.${ext}$`).test(f)) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=2592000').sendFile(path.join(ROOT, 'assets', dir, f), { cacheControl: false }, (e) => { if (e && !res.headersSent) res.status(404).end(); });
  };
  app.get('/static/fonts/:name', asset('fonts', 'woff2'));
  app.get('/icones/:name', asset('icones', 'png'));
  // script commun (glisser-déposer, cases à cocher, confirmations) : chargé seulement par les pages qui en ont besoin
  const APP_JS = fs.readFileSync(new URL('./client/app.js', import.meta.url), 'utf8');
  app.get('/static/app.js', (_req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').send(APP_JS));
  const SEARCH_JS = fs.readFileSync(new URL('./client/search.js', import.meta.url), 'utf8');
  app.get('/static/search.js', (_req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').send(SEARCH_JS));
  // installation : bureau (Chrome, Edge) et écran d'accueil du téléphone, une fois l'accès téléphone activé
  app.get('/manifest.webmanifest', (_req, res) => res.type('application/manifest+json').send(JSON.stringify({
    name: 'Cap Poste', short_name: 'Cap Poste', description: 'Cap Poste', id: '/', start_url: '/', scope: '/', display: 'standalone', lang: 'fr',
    background_color: '#f9f8f6', theme_color: '#f9f8f6',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }, ...[192, 512].flatMap((n) => ['any', 'maskable'].map((purpose) => ({ src: `/icones/icone-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose })))],
  })));
  app.get('/favicon.ico', (_req, res) => res.type('image/x-icon').set('Cache-Control', 'public, max-age=86400').send(fs.readFileSync(path.join(ROOT, 'assets', 'icones', 'favicon.ico'))));
  app.get('/icon.svg', (_req, res) => res.type('image/svg+xml').send(fs.readFileSync(path.join(ROOT, 'assets', 'icones', 'icone.svg'), 'utf8')));

  // — Assistant de démarrage (premier lancement) : étapes, état réel, liens vers les pages concernées
  app.get('/demarrage', (req, res) => send(res, V.onboardingPage({ st: onboardingState(ctx), csrf, ...flash(req) })));
  app.post('/demarrage/terminer', wrap((_req, res) => {
    finishOnboarding(ctx);
    back(res, '/', 'Configuration terminée : vous pouvez lancer une recherche. Les étapes ignorées restent accessibles depuis le menu.');
  }));
  // Accueil : quelques requêtes ciblées. Les anciennes listes (« /recherche », « /?vue= ») mènent à la page Offres, leurs filtres compris.
  const oldList = (q) => {
    const p = new URLSearchParams();
    for (const k of ['metier', 'origine']) for (const v of [].concat(q[k] ?? [])) p.append(k, String(v));
    if (q.periode) p.set('periode', String([].concat(q.periode)[0]));
    const tri = { score: 'score', date: 'recentes' }[q.tri] ?? (q.vue === 'meilleures' ? 'score' : null);
    if (tri) p.set('tri', tri);
    return `/all${p.size ? `?${p}` : ''}`;
  };
  app.get('/', (req, res) => {
    const q = req.query;
    if (q.stats !== undefined) return res.redirect(302, '/analytics'); // les chiffres vivent dans Analyse
    if (q.vue === 'historique') return res.redirect(302, '/recherche/historique');
    if (['dernieres', 'meilleures'].includes(q.vue) || ['liste', 'metier', 'origine', 'periode', 'min', 'tri'].some((k) => q[k] !== undefined)) return redirectLocal(res, oldList(q), 302);
    const now = new Date();
    const targets = (config.search.targets ?? []).filter((t) => t.enabled !== false).map((t) => ({ id: t.id, label: t.label ?? t.id }));
    const o = onboardingState(ctx);
    send(res, V.dashboard({
      onboarding: o.first ? o : null, cfg, csrf, targets, job: searchJob, timing: loadTiming(db), running: searchJob.state === 'running',
      lastRun: db.prepare('SELECT started_at, finished_at FROM search_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get() ?? null,
      reading: siteReading(), siteReads: browserReads(ctx.config, BROWSER_SITES), searchStale: Boolean(db.prepare("SELECT 1 FROM state WHERE key = 'search_stale'").get()),
      home: { cockpit: cockpitData(db, config, now), offers: homeOffers(db, ctx.config.search), goal: goalProgress(db, ctx.config, now) }, ...flash(req),
    }));
  });
  app.get('/recherche', (req, res) => redirectLocal(res, req.query.vue === 'reglages' ? '/settings' : req.query.vue === 'historique' ? '/recherche/historique' : searchJob.state === 'running' ? '/' : oldList(req.query), 302));
  app.get('/recherche/historique', (req, res) => send(res, V.searchHistoryPage({ rows: db.prepare('SELECT * FROM search_runs ORDER BY id DESC LIMIT 30').all(), ...flash(req) })));

  registerOffresRoutes(app, { ctx, db, csrf, cfg, send, back, wrap, flash, idOf, needOffer, noModel: (offer) => !hasPersonalModel(ctx, offer) });

  // nettoyage : écarte (réversible) les offres à traiter dont l'annonce n'est plus en ligne
  app.post('/offres/nettoyer', wrap(async (_req, res) => {
    const r = await cleanClosedOffers(ctx, { max: 60, fetchImpl: aggregators.fetchImpl });
    back(res, '/all', nb`${r.checked} annonce(s) vérifiée(s), ${r.closed} écartée(s) car plus en ligne${r.remaining ? ` ; ${r.remaining} restent à vérifier (relancez)` : ''}. Elles restent dans l’onglet « Écartées ».`);
  }));

  // moteurs IA connectés et activés (pour « Réécrire avec… »)
  const readyEngines = () => {
    try {
      return ENGINE_IDS.filter((id) => isEngineEnabled(ctx.config.ai, id) && ctx.llm.engines[id]?.detection?.state === 'ready').map((id) => ({ id, name: ENGINE_NAMES[id] }));
    } catch {
      return [];
    }
  };
  app.get('/offer/:id', (req, res) => {
    const full = needOffer(req, res);
    if (!full) return;
    const resume = full.app.cv_resume_id ? db.prepare('SELECT * FROM resumes WHERE id = ?').get(full.app.cv_resume_id) : null;
    // analyse unique de l'offre (cache, sans IA ici) et preuves proposées pour elle
    const analysis = (() => { try { return cachedAnalysis(db, full.offer.id); } catch { return null; } })();
    const evidence = (() => { try { return selectEvidence(db, analysis); } catch { return []; } })();
    const { tab: onglet, section } = V.ongletOf(req.query.onglet, full.app.status, { writing: letterJobs.get(full.app.job_id)?.state === 'running', written: Boolean(full.app.cover_letter) });
    res.locals.appJs = true;
    res.locals.nav = full.app.applied_at || full.app.status === 'APPROVED' ? '/candidatures' : '/all';
    send(res, V.dossierPage({ ...dossierData(db, full), onglet, section, queued: db.prepare("SELECT status FROM send_queue WHERE job_id = ? AND status IN ('pending','sending','manual','uncertain') ORDER BY id DESC").get(full.app.job_id)?.status ?? null, full, analysis, evidence, evidenceUsed: safeJson(full.app.evidence_used, null), noModel: !hasPersonalModel(ctx, full.offer), letterJob: letterJobView(full.app.job_id), readiness: offerReadiness(full.offer), rewriteEngines: readyEngines(), letterModels: Lib.listLetterModels(ctx.config.dataDir).map((m) => ({ id: m.id, label: m.label, length: Lib.lengthOf(m) })), resume, resumeAnalysis: resume ? safeJson(resume.analysis, {}) : null, cfg, csrf, firstName: loadProfile(db)?.identity.first_name, brief: buildBrief(ctx, full.offer.id), ...flash(req) }));
  });

  // Rédaction de la lettre EN ARRIÈRE-PLAN (une IA peut mettre 30 s à 2 min) : la page répond tout de suite et se met à jour seule
  const letterJobs = new Map(); // id candidature → { state: 'running'|'done'|'error', message, startedAt, at }
  // durées des dernières rédactions réussies : base de la barre de progression (estimation ; la fin, elle, est réelle)
  const letterDurations = [];
  const LETTER_EXPECTED_MS = 60_000;
  const letterJobView = (jobId) => {
    const j = letterJobs.get(jobId);
    if (!j || j.state !== 'running') return j ?? null;
    const expected = letterDurations.length ? letterDurations.reduce((a, b) => a + b, 0) / letterDurations.length : LETTER_EXPECTED_MS;
    const elapsed = Date.now() - j.startedAt;
    return { ...j, fraction: Math.min(0.95, elapsed / expected), etaMs: Math.max(0, expected - elapsed) }; // plafonné à 95 % tant que l'IA n'a pas répondu
  };
  const startLetterJob = (jobId, { label, work }) => {
    if (letterJobs.get(jobId)?.state === 'running') return false;
    const startedAt = Date.now();
    letterJobs.set(jobId, { state: 'running', message: `${label}. La page se met à jour toute seule.`, startedAt, at: startedAt });
    Promise.resolve()
      .then(work)
      .then((msg) => {
        letterDurations.push(Date.now() - startedAt);
        if (letterDurations.length > 5) letterDurations.shift();
        letterJobs.set(jobId, { state: 'done', message: msg ?? 'Lettre prête. Relisez-la avant d’approuver.', startedAt, at: Date.now() });
      })
      .catch((e) => {
        letterJobs.set(jobId, { state: 'error', message: `Échec : ${e.message}`, startedAt, at: Date.now() });
        ctx.logger?.log({ source: 'web', offer: String(jobId), action: 'letter.job', result: 'échec', error: e });
      });
    return true;
  };
  // sans annonce lisible, aucune rédaction : l'annonce est d'abord récupérée sur son site (Choisir le service public, données structurées), sinon à compléter à la main
  const ensureReady = (id) => ensureOfferReady(ctx, id, { getFull: A.getFull, afterFetch: (j) => scorePending(ctx, { only: [j], useAi: false }) }); // vous préparez déjà cette offre : pas d'appel pour la noter
  // « Préparer » : vous choisissez la longueur et le modèle (ou rien = recommandation et modèle automatique), la lettre est rédigée en arrière-plan
  app.post('/offer/:id/prepare', wrap(async (req, res) => {
    const id = idOf(req);
    const ready = await ensureReady(id);
    if (!ready.ready) return back(res, `/offer/${id}#completer`, ready.message, true);
    const model = String(req.body.model ?? '');
    if (model) {
      if (model !== 'defaut' && !Lib.listLetterModels(ctx.config.dataDir).some((m) => m.id === model)) return back(res, `/offer/${id}`, 'Modèle inconnu.', true);
      db.prepare('UPDATE applications SET letter_model = ? WHERE job_id = ?').run(model, id);
    }
    const force = Boolean(model); // un choix de modèle réécrit les textes existants
    const ok = startLetterJob(id, { label: 'Préparation de la candidature (CV et lettre)', work: async () => { await A.prepareApplication(ctx, id, { prepareDocuments: hooks.prepareDocuments && ((c, j) => hooks.prepareDocuments(c, j, { force }))}); return 'Candidature préparée : relisez la lettre, approuvez, puis postulez.'; } });
    back(res, `/offer/${id}`, ok ? 'Préparation lancée : la page se mettra à jour.' : 'Une préparation est déjà en cours pour cette offre.', !ok);
  }));
  app.post('/offer/:id/regenerate', wrap(async (req, res) => {
    if (!hooks.prepareDocuments) throw new A.WorkflowError('Génération de documents indisponible');
    const id = idOf(req);
    const ready = await ensureReady(id);
    if (!ready.ready) return back(res, `/offer/${id}#completer`, ready.message, true);
    const ok = startLetterJob(id, { label: 'Rédaction de la lettre et de l’e-mail en cours', work: async () => { await hooks.prepareDocuments(ctx, id, { force: true }); return 'Lettre et e-mail régénérés. Relisez-les avant d’approuver.'; } });
    back(res, `/offer/${id}`, ok ? 'Rédaction lancée : la page se mettra à jour (30 s à 2 min selon l’IA).' : 'Une rédaction est déjà en cours pour cette offre.', !ok);
  }));
  // une seule porte de validation : « À valider » (mêmes contrôles, même plafond, envoi différé annulable)
  app.post('/offer/:id/approve', wrap((req, res) => {
    const id = idOf(req);
    if (A.getApplicationByJob(db, id)?.status !== 'READY') return back(res, `/offer/${id}`, 'Préparez la candidature avant de la valider.', true);
    redirectLocal(res, `/a-valider?id=${id}`, 303);
  }));
  // génération à la demande depuis la fiche : « message court » ou « lettre », avec l'IA choisie ; le nouveau texte remplace l'actuel (l'ancien reste dans les versions)
  app.post('/offer/:id/generate', wrap(async (req, res) => {
    const id = idOf(req);
    if (req.body.kind === 'email') {
      // l'e-mail de candidature est reconstruit à partir de l'offre et de la personne à contacter (sans IA) ; l'approbation éventuelle est retirée
      const full = A.getFull(db, id);
      if (!full || !['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(full.app.status)) return back(res, `/offer/${id}`, 'Cette candidature n’est plus modifiable.', true);
      const mail = regenerateEmail(ctx, id);
      const { revoked } = A.updateDraft(ctx, id, { email_subject: mail.subject, email_body: mail.body });
      return back(res, `/offer/${id}#email`, `E-mail de candidature régénéré${revoked ? ' : l’approbation a été retirée, relisez puis réapprouvez' : ''}.`);
    }
    const ready = await ensureReady(id);
    if (!ready.ready) return back(res, `/offer/${id}#completer`, ready.message, true);
    const kind = req.body.kind === 'short' ? 'short' : 'full';
    const engine = String(req.body.engine ?? '');
    const model = String(req.body.model ?? '');
    const sansIa = engine === 'sans-ia';
    if (engine && !sansIa && !readyEngines().some((e) => e.id === engine)) return back(res, `/offer/${id}`, 'Cette IA n’est pas connectée ou pas activée.', true);
    if (model && model !== 'defaut' && !Lib.listLetterModels(ctx.config.dataDir).some((m) => m.id === model)) return back(res, `/offer/${id}`, 'Modèle inconnu.', true);
    const full = A.getFull(db, id);
    if (!full || !['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(full.app.status)) return back(res, `/offer/${id}`, 'Cette candidature n’est plus modifiable.', true);
    db.prepare('UPDATE applications SET letter_model = ? WHERE job_id = ?').run(model || null, id); // choix du modèle de lettre pour cette génération ('' = automatique)
    const label = kind === 'short' ? 'Message court' : 'Lettre de motivation';
    const ok = hooks.prepareDocuments && startLetterJob(id, { label: `${label} en cours de rédaction${sansIa ? ' sans IA' : engine ? ` avec ${ENGINE_NAMES[engine] ?? engine}` : ''}`, work: async () => { await hooks.prepareDocuments(sansIa ? { ...ctx, llm: { available: false, availableFor: () => false } } : ctx, id, { force: true, kind, engine: sansIa ? null : engine || null }); return `${label} générée. Relisez-la avant d’approuver.`; } });
    back(res, `/offer/${id}`, ok ? `${label} : rédaction lancée, la page se mettra à jour.` : 'Une rédaction est déjà en cours pour cette offre.', !ok);
  }));
  // réécriture de la lettre avec une autre IA connectée : une nouvelle VERSION (la lettre actuelle reste en place)
  app.post('/offer/:id/letter-rewrite', wrap(async (req, res) => {
    const id = idOf(req);
    const ready = await ensureReady(id);
    if (!ready.ready) return back(res, `/offer/${id}#completer`, ready.message, true);
    const engine = String(req.body.engine ?? '');
    const kind = req.body.kind === 'short' ? 'short' : 'full';
    if (!readyEngines().some((e) => e.id === engine)) return back(res, `/offer/${id}#versions`, 'Cette IA n’est pas connectée ou pas activée.', true);
    const full = A.getFull(db, id);
    if (!full || !['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(full.app.status)) return back(res, `/offer/${id}`, 'Cette candidature n’est plus modifiable.', true);
    const name = ENGINE_NAMES[engine] ?? engine;
    const ok = startLetterJob(id, { label: `Réécriture de la lettre avec ${name}`, work: async () => {
      const r = await (hooks.prepareDocuments ?? prepareDocuments)(ctx, id, { force: true, engine, keepCurrent: true, kind });
      if (!r.text) return 'Aucune lettre à rédiger pour cette offre.';
      return `Nouvelle version rédigée par ${name} : comparez-la dans « Versions de la lettre » puis « Utiliser cette version ».${r.issues?.length ? ` À relire : ${r.issues.join(' ; ')}` : ''}`;
    } });
    back(res, `/offer/${id}#versions`, ok ? `Réécriture avec ${name} lancée : la page se mettra à jour.` : 'Une rédaction est déjà en cours pour cette offre.', !ok);
  }));
  // pas de modèle personnel : rédaction d'un modèle par l'IA pour le métier de cette offre (relu ensuite par le candidat)
  app.post('/offer/:id/model-generate', wrap(async (req, res) => {
    const id = idOf(req);
    const full = A.getFull(db, id);
    if (!full) return back(res, '/', 'Offre introuvable.', true);
    const info = loadLetterInfo(ctx.config.dataDir);
    if (!info.city && !info.availability) return back(res, `/offer/${id}`, 'Renseignez d’abord votre ville et votre disponibilité (Documents → Informations pour mes lettres) : le modèle en tient compte.', true);
    const targets = ctx.config.search.targets ?? [];
    const tid = targetIdsOf(full.offer, ctx.config.search)[0] ?? targets[0]?.id;
    const target = targets.find((t) => t.id === tid);
    if (!target) return back(res, `/offer/${id}`, 'Aucun métier recherché : ajoutez-en dans Réglages.', true);
    try {
      const r = await draftModelFor(ctx, { target });
      back(res, `/offer/${id}`, `Modèle « ${r.model.label} » rédigé pour « ${target.label ?? target.id} » ${r.by === 'ia' ? 'par l’IA' : '(modèle de départ)'}${r.note ? ` (${r.note})` : ''}. Relisez-le dans Documents avant d’approuver.`);
    } catch (e) {
      back(res, `/offer/${id}`, e.message, true);
    }
  }));
  app.post('/offer/:id/letter-version/:vid/utiliser', wrap((req, res) => {
    try {
      const { revoked } = useVersion(ctx, idOf(req), Number(req.params.vid));
      back(res, `/offer/${idOf(req)}#lettre`, `Version adoptée${revoked ? '. Validation retirée, relisez puis réapprouvez' : ''}.`);
    } catch (e) {
      back(res, `/offer/${idOf(req)}#versions`, e.message, true);
    }
  }));
  // modèle de lettre imposé pour CETTE offre ('' = choix automatique, 'defaut' = modèle par défaut) ; la lettre est réécrite avec ce modèle
  app.post('/offer/:id/letter-model', wrap(async (req, res) => {
    const id = idOf(req);
    const ready = await ensureReady(id);
    if (!ready.ready) return back(res, `/offer/${id}#completer`, ready.message, true);
    const pick = String(req.body.model ?? '');
    if (pick && pick !== 'defaut' && !Lib.listLetterModels(ctx.config.dataDir).some((m) => m.id === pick)) return back(res, `/offer/${id}`, 'Modèle inconnu.', true);
    const full = A.getFull(db, id);
    if (!full || !['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(full.app.status)) return back(res, `/offer/${id}`, 'Cette candidature n’est plus modifiable.', true);
    if (full.app.status === 'APPROVED') A.revoke(ctx, id); // annule aussi l'envoi programmé
    db.prepare('UPDATE applications SET letter_model = ? WHERE job_id = ?').run(pick || null, id);
    const ok = hooks.prepareDocuments && startLetterJob(id, { label: 'Lettre réécrite avec le modèle choisi', work: async () => { await hooks.prepareDocuments(ctx, id, { force: true }); return 'Lettre réécrite avec ce modèle. Relisez-la avant d’approuver.'; } });
    back(res, `/offer/${id}`, ok ? 'Réécriture avec ce modèle lancée : la page se mettra à jour.' : 'Modèle enregistré.');
  }));
  app.post('/offer/:id/revoke', wrap((req, res) => (A.revoke(ctx, idOf(req)), req.body?.vers === 'a-valider' ? redirectLocal(res, `/a-valider?id=${idOf(req)}`, 303) : back(res, `/offer/${idOf(req)}`, 'Approbation retirée.'))));

  app.get('/offer/:id/edit', (req, res) => {
    res.locals.nav = '/candidatures';
    const full = needOffer(req, res);
    if (!full) return;
    const resumes = db.prepare(`SELECT * FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all().map((r) => ({ ...r, layout: safeJson(r.analysis, {}).layout ?? '' }));
    const profile = loadProfile(db);
    const flags = full.app.cover_letter && profile ? findUnsupportedClaims(full.app.cover_letter, { profile, offer: full.offer }) : [];
    send(res, V.editPage({ full, resumes, flags, csrf, ...flash(req) }));
  });
  app.post('/offer/:id/edit', wrap((req, res) => {
    const b = req.body;
    const { revoked } = A.updateDraft(ctx, idOf(req), { cv_resume_id: b.cv_resume_id, cv_variant: b.cv_variant, cover_letter: b.cover_letter, short_message: b.short_message, email_subject: b.email_subject, email_body: b.email_body, notes: b.notes });
    const profile = loadProfile(db);
    const flags = profile && b.cover_letter ? findUnsupportedClaims(b.cover_letter, { profile, offer: A.getFull(db, idOf(req)).offer }) : [];
    back(res, `/offer/${idOf(req)}/edit`, `Enregistré${revoked ? '. L’approbation a été retirée, réapprouvez après relecture' : ''}${flags.length ? ` · attention : ${flags.join(' ; ')}` : ''}.`, flags.length > 0);
  }));

  const pdf = (res, name, buf) => res.type('application/pdf').set('Content-Disposition', `inline; filename="${name}"`).send(buf);
  app.get('/offer/:id/letter.pdf', wrap(async (req, res) => {
    const full = needOffer(req, res);
    if (!full) return;
    if (!full.app.cover_letter) return res.status(404).send('Pas de lettre');
    pdf(res, 'lettre-de-motivation.pdf', await renderLetterPdf({ text: full.app.cover_letter, profile: loadProfile(db), offer: full.offer, city: senderCity(ctx, loadProfile(db)), gender: genderOf(ctx) }));
  }));
  // lettre au format Word : modifiable avant envoi (ville, date, formulations…)
  app.get('/offer/:id/letter.docx', wrap(async (req, res) => {
    const full = needOffer(req, res);
    if (!full) return;
    if (!full.app.cover_letter) return res.status(404).send('Pas de lettre');
    const profile = loadProfile(db);
    const buf = letterDocx({ text: full.app.cover_letter, identity: profile?.identity ?? {}, company: companyKnown(full.offer) ? naturalCompany(full.offer.company) : '', role: naturalRole(roleOf(full.offer.title), genderOf(ctx)), city: senderCity(ctx, profile), dateText: frDate() });
    res.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').set('Content-Disposition', 'attachment; filename="lettre-de-motivation.docx"').send(buf);
  }));
  app.get('/offer/:id/cv-adapted.pdf', wrap(async (req, res) => {
    const full = needOffer(req, res);
    if (!full) return;
    pdf(res, 'cv-adapte.pdf', await renderCvPdf(arrangeCv(loadProfile(db), full.offer)));
  }));

  app.get('/offer/:id/apply', wrap(async (req, res) => {
    res.locals.nav = '/candidatures';
    const full = needOffer(req, res);
    if (!full) return;
    const o = full.offer;
    const plan = o.contact_email
      ? { description: "L'annonce publie une adresse e-mail de candidature : relisez puis validez la candidature dans « À valider » ; l'e-mail part 10 minutes plus tard, annulable. Vous pouvez aussi déposer un brouillon dans votre messagerie.", email: o.contact_email, url: o.apply_url ?? o.url }
      : { description: "Aucune adresse e-mail de candidature n'est publiée : la candidature se fait sur le site de l'annonce. L'agent ne soumet jamais de formulaire à votre place. Ouvrez le lien, joignez le CV et collez la lettre, puis marquez la candidature comme envoyée.", email: null, url: o.apply_url ?? o.url };
    send(res, V.applyPage({ full, plan, csrf, ...flash(req) }));
  }));
  // brouillon de candidature : déposé dans le dossier Brouillons de votre boîte (jamais envoyé) ; sans boîte connectée, fichier .eml
  app.post('/offer/:id/draft', wrap(async (req, res) => {
    const id = idOf(req);
    try {
      const r = await createDraftInMailbox(ctx, id, { hub: hub() });
      back(res, `/offer/${id}/apply`, `Brouillon déposé dans « ${r.folder} » de ${r.account}. Rien n’a été envoyé : relisez-le dans votre messagerie puis envoyez-le vous-même.`);
    } catch (e) {
      if (!(e instanceof A.WorkflowError || e instanceof AccountError)) throw e;
      back(res, `/offer/${id}/apply`, e.message, true);
    }
  }));
  app.get('/offer/:id/draft.eml', wrap(async (req, res) => {
    const id = idOf(req);
    try {
      const raw = await draftEmlFile(ctx, id);
      res.type('message/rfc822').set('Content-Disposition', `attachment; filename="brouillon-candidature-${id}.eml"`).send(raw);
    } catch (e) {
      if (!(e instanceof A.WorkflowError)) throw e;
      back(res, `/offer/${id}/apply`, e.message, true);
    }
  }));
  // — Candidatures envoyées hors de l'outil : lecture du dossier Envoyés (enveloppes seules, 10 min de cache), confirmation par clic
  const sentCache = { at: 0, sources: [], errors: [] };
  const readSentAll = async () => {
    if (ctx.sentProvider) return ctx.sentProvider();
    if (Date.now() - sentCache.at < 10 * 60_000) return sentCache;
    const sources = [];
    const errors = [];
    for (const acc of hub().enabled()) {
      if (acc.method !== 'imap') continue;
      try {
        const r = await hub().readSent(acc.id, { sinceDays: 60 });
        sources.push({ accountId: acc.id, messages: r.messages });
      } catch (e) {
        errors.push(`${acc.address} : ${e.message}`);
      }
    }
    Object.assign(sentCache, { at: Date.now(), sources, errors });
    return sentCache;
  };
  const dismissedSent = () => new Set(getUi(db, 'sent-dismissed', []));
  const rememberDismissed = (key) => setUi(db, 'sent-dismissed', [...new Set([...getUi(db, 'sent-dismissed', []), String(key)])].slice(-500));
  const sentBannerHtml = async () => {
    const r = await readSentAll();
    const offers = db.prepare(`SELECT a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS job_title, j.contact_email, a.status
      FROM applications a JOIN job_offers j ON j.id = a.job_id`).all();
    const list = matchSentToOffers(r.sources ?? [], offers, dismissedSent()).slice(0, 8);
    if (!list.length && !(r.errors ?? []).length) return '';
    return sentBanner({ list, errors: r.errors ?? [], csrf }).toString();
  };
  app.post('/suivi/sent/confirm', wrap((req, res) => {
    const to = safeBack(req.body?.back, '/candidatures?vue=liste');
    const at = new Date(String(req.body?.at ?? ''));
    if (Number.isNaN(at.getTime())) return back(res, to, 'Date d’envoi illisible.', true);
    try {
      A.recordExternalApplication(ctx, Number(req.body?.job), { at: at.toISOString(), note: 'envoyée hors de l’outil (détectée dans le dossier Envoyés)' });
      rememberDismissed(req.body?.key ?? '');
      sentCache.at = 0; // la liste se rafraîchit au prochain affichage
      back(res, to, 'Candidature enregistrée comme envoyée, à la date du message.');
    } catch (e) {
      if (!(e instanceof A.WorkflowError)) throw e;
      back(res, to, e.message, true);
    }
  }));
  app.post('/suivi/sent/ignore', wrap((req, res) => {
    rememberDismissed(req.body?.key ?? '');
    back(res, safeBack(req.body?.back, '/candidatures?vue=liste'), 'Ignorée : ce message ne sera plus proposé.');
  }));
  app.post('/offer/:id/applied', wrap((req, res) => (A.markApplied(ctx, idOf(req)), back(res, `/offer/${idOf(req)}`, 'Marquée comme envoyée.'))));
  // « Non, pas encore » : la candidature reste approuvée ; l'étape est simplement notée dans le journal
  app.post('/offer/:id/not-applied', wrap((req, res) => {
    const full = A.getFull(db, idOf(req));
    ctx.logger?.log({ source: full?.offer.source ?? 'web', offer: full?.offer.title, action: 'apply.not-confirmed', result: 'candidature non déposée pour l’instant (reste approuvée)' });
    back(res, `/offer/${idOf(req)}/apply`, 'D’accord : la candidature reste approuvée. Revenez ici quand vous aurez postulé.');
  }));
  registerAnalyseRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash });

  app.post('/offer/:id/outcome', wrap((req, res) => {
    const b = req.body;
    A.recordOutcome(ctx, idOf(req), { type: String(b.type), note: String(b.note ?? ''), reason: b.reason || null, skills: String(b.skills ?? '').split(',').map((x) => x.trim()).filter(Boolean), experienceLevel: b.experience_level || null, profileType: b.profile_type || null });
    back(res, b.ret === 'candidatures' ? '/candidatures' : `/offer/${idOf(req)}`, 'Réponse enregistrée.');
  }));

  app.get('/offer/:id/interview', (req, res) => {
    const full = needOffer(req, res);
    if (!full) return;
    const practice = db.prepare('SELECT * FROM interview_practice WHERE application_id = ? ORDER BY id DESC LIMIT 10').all(full.app.id).map((p) => ({ ...p, analysis: safeJson(p.analysis, { tips: [], words: 0, score: 0 }) }));
    send(res, V.interviewPage({ full, prep: loadInterviewPrep(db, full.offer.id), debrief: getInterviewNotes(db, full.app.id).debrief, practice, csrf, ...flash(req) }));
  });
  app.post('/offer/:id/interview/generate', wrap(async (req, res) => {
    const full = A.getFull(db, idOf(req));
    if (!full || !['INTERVIEW', 'OFFER'].includes(full.app.status)) throw new A.WorkflowError("La préparation d'entretien est réservée aux candidatures au statut « Entretien »");
    if (typeof req.body?.debrief === 'string') saveInterviewNotes(db, full.app.id, { debrief: req.body.debrief });
    await generateInterviewPrep(ctx, idOf(req), { stage: isStage(req.body?.stage) ? req.body.stage : null });
    back(res, `/offer/${idOf(req)}/interview`, 'Plan d’entretien généré.');
  }));
  app.post('/offer/:id/interview/practice', wrap(async (req, res) => {
    try {
      await practiceAnswer(ctx, idOf(req), { question: String(req.body.question ?? ''), answer: String(req.body.answer ?? '') });
    } catch (e) {
      return back(res, `/offer/${idOf(req)}/interview`, e.message, true);
    }
    back(res, `/offer/${idOf(req)}/interview`, 'Réponse analysée : voir « Mes entraînements » en bas de page.');
  }));

  // avis de l'IA sur UNE offre, seulement sur votre clic (la recherche et le score se font sans IA)
  app.post('/offer/:id/avis-ia', wrap(async (req, res) => {
    const id = idOf(req);
    const [r] = await scorePending(ctx, { only: [id], useAi: true, force: true });
    back(res, `/offer/${id}#offre`, r?.by === 'ai' ? 'Avis de l’IA ajouté à cette offre.' : 'L’IA n’a pas répondu : le score sans IA est conservé.', r?.by !== 'ai');
  }));
  app.post('/offer/:id/complete', wrap(async (req, res) => {
    try {
      completeOffer(db, idOf(req), { description: String(req.body.description ?? ''), company: req.body.company, location: req.body.location, contract: req.body.contract });
    } catch (e) {
      return back(res, `/offer/${idOf(req)}`, e.message, true);
    }
    await scorePending(ctx, { only: [idOf(req)] });
    back(res, `/offer/${idOf(req)}`, 'Annonce complétée et réévaluée.');
  }));




  const { aiView } = registerAiRoutes(app, { ctx, config, csrf, send, back, wrap, flash, mailing, ai });
  // — Comptes e-mail : indépendants du fournisseur (IMAP guidé avec mot de passe d'application : Gmail, Outlook, Yahoo, Orange, Free, Proton Bridge, générique). Secrets : coffre chiffré,
  //   jamais dans une page ni dans .env. Lecture seule.
  const hub = () => accountsOf(ctx, { fetchImpl: mailing.fetchImpl, imapClientFactory: mailing.imapClientFactory, resolveMx: mailing.resolveMx, passphrase: mailing.passphrase });
  const accountView = (a) => ({ id: a.id, address: a.address, provider: a.provider, label: ACC_PROVIDERS[a.provider]?.label ?? a.provider, method: a.method, enabled: a.enabled, needsReauth: Boolean(a.needsReauth), lastError: a.lastError ?? null, lastSyncAt: a.lastSyncAt ?? null, scopes: a.scopes ?? [], canSend: a.method === 'imap', sendEnabled: a.sendEnabled === true, smtp: a.method === 'imap' ? hub().smtpSettings(a) : null });
  // Connexions « historiques » (session Outlook Web par navigateur, IMAP enregistré dans .env) : affichées comme des comptes
  // pour que la page Comptes et le tableau de bord disent la vérité (avant, elles n'apparaissaient que dans un encadré optionnel).
  const legacyRows = () => {
    const st = mailingState(ctx.config);
    const rows = [];
    const info = webSessionInfo(ctx.config);
    if (st.web.connected) rows.push({ id: 'web', legacy: 'web', address: info?.address || 'Outlook Web (navigateur)', provider: 'outlook-web', label: 'Outlook Web (session du navigateur)', method: 'browser', enabled: st.web.active, needsReauth: false, lastError: null, lastSyncAt: info?.lastSyncAt ?? null, scopes: [] });
    if (st.imap.configured) rows.push({ id: 'env-imap', legacy: 'imap', address: st.imap.user || 'IMAP (.env)', provider: st.imap.provider, label: `${st.imap.label} (IMAP enregistré dans .env)`, method: 'imap', enabled: st.imap.active, needsReauth: false, lastError: null, lastSyncAt: null, scopes: [] });
    return rows;
  };
  const allAccounts = () => [...hub().list().map(accountView), ...legacyRows()];
  const providersForView = () => Object.entries(ACC_PROVIDERS).map(([id, p]) => ({ id, label: p.label, guide: p.guide, methods: p.methods, imap: p.imap, local: Boolean(p.local), validated: p.validated }));
  // — « Connecter ma messagerie » : une seule page, deux méthodes (navigateur · IMAP avec mot de passe d'application).
  //   Elle réutilise les connecteurs existants (Outlook Web, comptes IMAP du coffre) ; rien n'est dupliqué.
  let webJob = { state: 'idle', message: '' };
  const mailboxView = async (address, provider) => {
    return {
      address, provider, st: mailingState(ctx.config), webJob,
      browser: { readers: BROWSER_READERS, webmail: WEBMAIL },
      appPassword: { note: APP_PASSWORD_NOTE, info: APP_PASSWORD, providers: providersForView().filter((p) => p.imap), securityModes: SECURITY_MODES },
      methods: METHODS,
    };
  };
  app.get('/messagerie', wrap(async (req, res) => {
    const address = String(req.query.address ?? '').trim();
    const provider = ACC_PROVIDERS[req.query.provider] ? String(req.query.provider) : '';
    send(res, V.mailboxPage({ ...(await mailboxView(address, provider)), csrf, ...flash(req) }));
  }));
  app.post('/messagerie/detect', wrap(async (req, res) => {
    const address = String(req.body?.address ?? '').trim();
    if (!looksLikeEmail(address)) return back(res, '/messagerie', 'Adresse e-mail invalide.', true);
    const d = await hub().detect(address);
    redirectLocal(res, `/messagerie?address=${encodeURIComponent(address)}&provider=${encodeURIComponent(d.provider ?? '')}`);
  }));
  // 1. navigateur : la fenêtre s'ouvre sur cet ordinateur, VOUS vous connectez ; la page se met à jour quand c'est fini
  app.post('/messagerie/navigateur/connecter', wrap((_req, res) => {
    if (webJob.state === 'running') return back(res, '/messagerie', 'Une connexion est déjà en cours : terminez-la dans la fenêtre du navigateur.', true);
    webJob = { state: 'running', message: 'Fenêtre de connexion ouverte : connectez-vous vous-même (mot de passe, vérification éventuelle). Elle se fermera toute seule.' };
    (mailing.webConnect ?? connectWebSession)(ctx.config, { playwright: mailing.playwright, timeoutMs: mailing.webTimeoutMs })
      .then(() => {
        webJob = { state: 'done', message: 'Outlook Web connecté.' };
        if (ctx.config.mail.transport !== 'browser') applyEnv({ MAIL_TRANSPORT: 'browser' });
        ctx.logger?.log({ source: 'messagerie', action: 'web.connect', result: 'session Outlook Web connectée' });
      })
      .catch((e) => { webJob = { state: 'error', message: e.message }; });
    back(res, '/messagerie', webJob.message);
  }));
  app.post('/messagerie/navigateur/tester', wrap(async (_req, res) => {
    try {
      const r = await checkWebSession(ctx.config, { playwright: mailing.playwright });
      back(res, '/messagerie', nb`Session valide : ${r.visible} message(s) visibles (rien n’a été ouvert ni modifié).`);
    } catch (e) {
      back(res, '/messagerie', e.message, true);
    }
  }));
  app.post('/messagerie/navigateur/lecture', (_req, res) => {
    const on = ctx.config.mail.transport === 'browser';
    applyEnv({ MAIL_TRANSPORT: on ? 'file' : 'browser' });
    back(res, '/messagerie', on ? 'Lecture par le navigateur désactivée.' : 'Lecture par le navigateur activée.');
  });
  app.post('/messagerie/navigateur/oublier', (_req, res) => {
    forgetWebSession(ctx.config);
    webJob = { state: 'idle', message: '' };
    if (ctx.config.mail.transport === 'browser') applyEnv({ MAIL_TRANSPORT: 'file' });
    back(res, '/messagerie', 'Session du navigateur oubliée.');
  });

  app.get('/comptes', (req, res) => send(res, V.accountsPage({ accounts: allAccounts(), protection: hub().protection, lookback: lookbackDays(ctx.config.dataDir), csrf, ...flash(req) })));
  app.post('/comptes/fenetre', wrap((req, res) => {
    try {
      const n = saveLookbackDays(ctx.config.dataDir, req.body?.days);
      back(res, '/comptes', `Lecture des e-mails : les ${n} derniers jours à partir de la prochaine vérification.`);
    } catch (e) {
      back(res, '/comptes', e.message, true);
    }
  }));
  app.post('/comptes/detect', wrap(async (req, res) => {
    const address = String(req.body?.address ?? '').trim();
    if (!looksLikeEmail(address)) return back(res, '/comptes', 'Adresse e-mail invalide.', true);
    const d = await hub().detect(address);
    redirectLocal(res, `/comptes/ajouter?address=${encodeURIComponent(address)}&provider=${encodeURIComponent(d.provider ?? '')}&via=${d.via ?? ''}${d.hint ? `&hint=${d.hint}` : ''}`);
  }));
  app.get('/comptes/ajouter', (req, res) => {
    const address = String(req.query.address ?? '').trim();
    const provider = ACC_PROVIDERS[req.query.provider] ? String(req.query.provider) : '';
    send(res, V.addAccountPage({ address, provider, via: String(req.query.via ?? ''), hint: String(req.query.hint ?? ''), providers: providersForView(), securityModes: SECURITY_MODES, csrf, ...flash(req) }));
  });
  app.post('/comptes/imap/save', wrap(async (req, res) => {
    const b = req.body ?? {};
    const address = String(b.address ?? '').trim();
    const provider = ACC_PROVIDERS[b.provider] ? String(b.provider) : 'custom';
    const here = `/comptes/ajouter?address=${encodeURIComponent(address)}&provider=${provider}`;
    const h = hub();
    const existed = h.registry.find(address, 'imap');
    let acc;
    try {
      acc = h.addImap({ address, provider, host: String(b.host ?? '').trim() || undefined, port: String(b.port ?? '').trim() || undefined, security: String(b.security ?? '') || undefined, user: String(b.user ?? '').trim() || undefined, password: String(b.password ?? '').trim() });
    } catch (e) {
      return back(res, here, e.message, true);
    }
    try {
      const r = await h.test(acc.id);
      ctx.logger?.log({ source: 'comptes', action: 'imap.connect', result: `connecté (${ACC_PROVIDERS[provider].label})` });
      back(res, '/comptes', nb`Compte ${address} connecté : ${r.messages} message(s) en boîte de réception (lecture seule, rien n’a été lu ni modifié).`);
    } catch (e) {
      if (!existed) await h.remove(acc.id);
      back(res, here, `Connexion impossible : ${e.message} (compte non enregistré).`, true);
    }
  }));
  const withAccount = (fn) => wrap(async (req, res) => {
    const a = hub().get(req.params.id);
    if (!a) return back(res, '/comptes', 'Compte introuvable.', true);
    return fn(a, req, res);
  });
  app.post('/comptes/:id/test', withAccount(async (a, _req, res) => {
    try {
      const r = await hub().test(a.id);
      back(res, '/comptes', nb`${a.address} : connexion OK, ${r.messages} message(s) en boîte de réception. Permissions : ${r.permissions.join(' ; ')}.`);
    } catch (e) {
      back(res, '/comptes', `${a.address} : ${e.message}`, true);
    }
  }));
  app.post('/comptes/:id/toggle', withAccount((a, _req, res) => {
    hub().setEnabled(a.id, !a.enabled);
    back(res, '/comptes', a.enabled ? `${a.address} désactivé.` : `${a.address} activé.`);
  }));
  // — Envoi (SMTP) : désactivé par défaut ; activé compte par compte, jamais automatique (voir src/mail/sender.js)
  app.post('/comptes/:id/envoi', withAccount((a, req, res) => {
    const on = req.body?.action === 'activer';
    try {
      if (on && req.body?.confirm !== 'on') return back(res, '/comptes', 'Cochez la case de confirmation pour autoriser l’envoi depuis cette adresse.', true);
      const smtp = on && String(req.body?.smtp_host ?? '').trim() ? { host: String(req.body.smtp_host).trim().slice(0, 200), port: Number(req.body.smtp_port) || undefined, security: ['ssl', 'starttls'].includes(req.body.smtp_security) ? req.body.smtp_security : undefined } : null;
      hub().setSending(a.id, on, smtp);
      ctx.logger?.log({ source: 'comptes', action: on ? 'envoi.active' : 'envoi.desactive', result: a.address });
      back(res, '/comptes', on ? `Envoi activé pour ${a.address} : une candidature n'est envoyée que lorsque vous cliquez sur « Envoyer » et confirmez. Testez la connexion d'envoi.` : `Envoi désactivé pour ${a.address}.`);
    } catch (e) {
      back(res, '/comptes', e.message, true);
    }
  }));
  app.post('/comptes/:id/envoi/test', withAccount(async (a, _req, res) => {
    try {
      const r = await hub().smtpTest(a.id);
      back(res, '/comptes', `${a.address} : connexion d'envoi OK (${r.host}). Aucun message n'a été envoyé.`);
    } catch (e) {
      back(res, '/comptes', `${a.address} : ${e.message}`, true);
    }
  }));
  app.post('/comptes/:id/resync', withAccount((a, _req, res) => {
    hub().resetSync(a.id);
    back(res, '/comptes', `${a.address} : synchronisation réinitialisée, le prochain passage relira les derniers jours.`);
  }));
  app.post('/comptes/:id/delete', withAccount(async (a, _req, res) => {
    const r = await hub().remove(a.id);
    ctx.logger?.log({ source: 'comptes', action: 'compte.supprime', result: a.address });
    back(res, '/comptes', `${a.address} déconnecté : secrets et état de synchronisation supprimés${r.revoked === true ? ', accès révoqué chez le fournisseur' : r.revoked === false ? ' (révocation chez le fournisseur impossible : retirez l’accès dans les paramètres de sécurité de votre compte)' : ''}.`);
  }));

  // — Mailing : lecture de la boîte (Gmail, Proton via Bridge, Orange, Free…, Outlook Web, Outlook Azure). Le mot de passe d'application
  //   n'est jamais renvoyé dans une page : il est écrit dans .env (ignoré par Git) et lu côté serveur uniquement.
  const envFile = mailing.envFile ?? path.join(ROOT, '.env');
  const applyEnv = (values) => {
    setEnvValues(envFile, values, { template: path.join(ROOT, '.env.example') });
    const env = mailing.env ?? process.env;
    for (const [k, v] of Object.entries(values)) {
      if (v === null || v === '') delete env[k];
      else env[k] = String(v);
    }
    const fresh = buildConfig(env);
    Object.assign(ctx.config.mail, fresh.mail); // en place : les autres pages gardent la même configuration
    ctx.mailer = createMailer(ctx.config, mailing.mailerOptions);
  };
  app.get('/mailing', (_req, res) => res.redirect('/comptes'));
  app.post('/mailing/imap/save', wrap(async (req, res) => {
    const b = req.body ?? {};
    const user = String(b.user ?? '').trim();
    if (!looksLikeEmail(user) && !/^[\w.\-]{2,}$/.test(user)) return back(res, '/mailing', 'Adresse e-mail invalide.', true);
    const provider = String(b.provider || providerForEmail(user) || 'custom');
    if (!PROVIDERS[provider]) return back(res, '/mailing', 'Fournisseur inconnu.', true);
    const values = { MAIL_IMAP_PROVIDER: provider, MAIL_IMAP_USER: user };
    const pwd = String(b.password ?? '').trim();
    if (pwd) values.MAIL_IMAP_PASSWORD = pwd;
    else if (!ctx.config.mail.imap.password) return back(res, '/mailing', 'Le mot de passe d’application est obligatoire.', true);
    if (provider === 'custom') {
      const host = String(b.host ?? '').trim();
      if (!/^[a-z0-9.\-]+$/i.test(host)) return back(res, '/mailing', 'Serveur IMAP invalide (exemple : imap.exemple.fr).', true);
      values.MAIL_IMAP_HOST = host;
    }
    applyEnv(values);
    try {
      const r = await testImap(ctx.config, { clientFactory: mailing.imapClientFactory });
      applyEnv({ MAIL_TRANSPORT: 'imap' });
      ctx.logger?.log({ source: 'mailing', action: 'imap.connect', result: `connecté (${PROVIDERS[provider].label})` });
      back(res, '/mailing', nb`Messagerie connectée et activée : ${r.messages} message(s) en boîte de réception (rien n’a été lu ni modifié).`);
    } catch (e) {
      ctx.logger?.log({ source: 'mailing', action: 'imap.connect', result: 'échec', error: e });
      back(res, '/mailing', `Enregistré, mais la connexion a échoué : ${e.message}`, true);
    }
  }));
  app.post('/mailing/imap/test', wrap(async (_req, res) => {
    try {
      const r = await testImap(ctx.config, { clientFactory: mailing.imapClientFactory });
      back(res, '/mailing', nb`Connexion OK : ${r.messages} message(s) en boîte de réception (rien n’a été lu ni modifié).`);
    } catch (e) {
      back(res, '/mailing', e.message, true);
    }
  }));
  app.post('/mailing/imap/toggle', (_req, res) => {
    const on = ctx.config.mail.transport === 'imap';
    applyEnv({ MAIL_TRANSPORT: on ? 'file' : 'imap' });
    back(res, '/mailing', on ? 'Lecture de votre messagerie désactivée.' : 'Lecture de votre messagerie activée.');
  });
  app.post('/mailing/imap/disconnect', (_req, res) => {
    applyEnv({ MAIL_IMAP_PROVIDER: null, MAIL_IMAP_USER: null, MAIL_IMAP_PASSWORD: null, MAIL_IMAP_HOST: null, MAIL_IMAP_PORT: null, ...(ctx.config.mail.transport === 'imap' ? { MAIL_TRANSPORT: 'file' } : {}) });
    back(res, '/mailing', 'Messagerie déconnectée : l’adresse et le mot de passe ont été retirés de .env.');
  });
  app.post('/mailing/web/test', wrap(async (_req, res) => {
    try {
      const r = await checkWebSession(ctx.config, { playwright: mailing.playwright });
      back(res, '/mailing', nb`Session Outlook Web valide : ${r.visible} message(s) visibles (rien n’a été ouvert ni modifié).`);
    } catch (e) {
      back(res, '/mailing', e.message, true);
    }
  }));
  app.post('/mailing/web/toggle', (_req, res) => {
    const on = ctx.config.mail.transport === 'browser';
    applyEnv({ MAIL_TRANSPORT: on ? 'file' : 'browser' });
    back(res, '/mailing', on ? 'Lecture d’Outlook Web désactivée.' : 'Lecture d’Outlook Web activée.');
  });
  app.post('/mailing/web/disconnect', (_req, res) => {
    forgetWebSession(ctx.config);
    if (ctx.config.mail.transport === 'browser') applyEnv({ MAIL_TRANSPORT: 'file' });
    back(res, '/mailing', 'Session Outlook Web oubliée.');
  });


  // — Agrégateurs d'offres : France Travail (clés) et JobSpy (option). Les clés vont dans .env, jamais dans une page.
  const detectJs = (c) => (aggregators.jobspyDetect ?? detectJobspy)(c);
  const reloadSearch = () => {
    const before = ctx.config.search;
    ctx.config.search = loadSearchConfig({ basePath: ctx.config.searchPaths.basePath, localPath: ctx.config.searchPaths.localPath });
    // un métier retiré ou désactivé : ses candidatures non envoyées ne restent pas proposées (une nouvelle recherche est demandée)
    if (before) purgeUnsentForRemovedTargets(db, before, ctx.config.search);
  };
  const applyKeys = (values) => {
    applyEnv({ ...values });
    const fresh = buildConfig(mailing.env ?? process.env);
    for (const k of ['ft', 'jobspy']) ctx.config[k] = fresh[k];
  };
  /** Sources dont l'âge maximal des offres peut être réglé à part (page « Sites d'emploi »). */
  const AGE_KEYS = ['francetravail', 'jobspy', ...SCRAPERS.map((x) => x.key)];
  const aggView = () => ({
    summary: aggregatorsSummary(ctx.config, { detect: detectJs }),
    apis: JOB_APIS.map((a) => ({ id: a.id, label: a.label, kind: a.kind, url: a.url, steps: a.steps, fields: a.fields, ready: a.ready(ctx.config), enabled: ctx.config.search.sources?.[a.id]?.enabled !== false })),
    ages: Object.fromEntries(AGE_KEYS.map((k) => [k, ctx.config.search.sources?.[k]?.maxAgeDays ?? null])), globalDays: ctx.config.search.maxAgeDays,
    feeds: feedsOf(ctx.config).map((f, i) => ({ i, name: f.name, url: f.url, enabled: f.enabled !== false })),
    suggested: FEED_PRESETS.filter((x) => !feedsOf(ctx.config).some((f) => f.url === x.url)),
    sites: sitesView(ctx.config), careers: careerPagesOf(ctx.config).map((x, i) => ({ ...x, i })), reading: siteReading(),
    jobspy: { ...JOBSPY, enabled: ctx.config.search.sources?.jobspy?.enabled === true, sites: ctx.config.search.sources?.jobspy?.sites ?? ['indeed', 'hellowork'], allSites: JOBSPY_SITES, detection: detectJs(ctx.config), resultsWanted: ctx.config.search.sources?.jobspy?.resultsWanted ?? null, maxQueries: ctx.config.search.sources?.jobspy?.maxQueries ?? null, delayMs: ctx.config.search.sources?.jobspy?.delayMs ?? null },
  });
  app.get('/agregateurs', (req, res) => send(res, V.aggregatorsPage({ ...aggView(), health: lastHealth(ctx), csrf, ...flash(req) })));
  // — Mise à jour du programme depuis le tableau de bord (voir src/launcher/web-update.js : sauvegarde, confirmation, processus séparé)
  const updater = updaterOverride ?? createUpdateManager(ctx, { ...(appRoot ? { root: appRoot } : {}), busy: () => searchJob.state === 'running', restart });
  app.get('/maj/etat', (_req, res) => { const st = updater.status(); res.json({ ok: true, version: st.version, state: st.job.state, phase: st.job.phase ?? '' }); });
  app.get('/maj', (req, res) => {
    const u = updater.status({ fetch: req.query.verifier === '1' });
    const restarting = req.query.redemarre === '1' || u.job.phase === 'restarting';
    const recent = req.query.ok === '1';
    let out = V.updatePage({ u, restarting, recent, csrf, ...flash(req) }).toString();
    if (u.job.state === 'running' || ['selfcheck', 'restarting'].includes(u.job.phase) || restarting) {
      // suivi sans rechargement aveugle : un petit script (propre à cette page) interroge /maj/etat, recharge quand l'étape change,
      // et, si le serveur redémarre (arrêt puis retour), ouvre la page de confirmation dès que la nouvelle version répond
      const nonce = crypto.randomBytes(12).toString('base64');
      res.set('Content-Security-Policy', `default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'`);
      const js = `(function(){var down=false,first=null;function poll(){fetch('/maj/etat',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){var k=j.state+'|'+j.phase;if(down){location.href='/maj?ok=1';return;}if(first===null){first=k;}else if(k!==first){location.reload();return;}setTimeout(poll,600);}).catch(function(){down=true;setTimeout(poll,400);});}setTimeout(poll,600);})();`;
      out = out.replace('</body>', `<script nonce="${nonce}">${js}</script></body>`).replace(/<meta http-equiv="refresh"[^>]*>/, '');
    }
    send(res, out); // barre du haut, mode nuit et version, comme partout
  });
  // bouton « Vérifier maintenant » : vérification réelle sur GitHub (processus séparé, la page n'attend pas le réseau plus que nécessaire)
  app.post('/maj/verifier', wrap(async (_req, res) => {
    const r = ctx.updateWatch?.checkNow ? await ctx.updateWatch.checkNow() : null;
    const behind = r?.behind ?? updater.status({ fetch: true }).git.behind ?? 0;
    back(res, '/maj', behind > 0 ? nb`Vérification faite : ${behind} nouveauté(s) disponible(s), voir ci-dessus.` : 'Vérification faite : vous avez la dernière version.');
  }));
  app.post('/maj/lancer', wrap((req, res) => {
    const kind = String(req.body?.action ?? 'update');
    const r = updater.start(kind);
    back(res, '/maj', r.ok ? 'Opération lancée : le déroulé s’affiche ci-dessous.' : r.error, !r.ok);
  }));
  app.post('/maj/redemarrer', wrap((req, res) => {
    if (!updater.restart()) return back(res, '/maj', 'Le redémarrage automatique n’est pas disponible ici : fermez la fenêtre et relancez « candidature ».', true);
    back(res, '/maj?redemarre=1', 'Redémarrage en cours…');
  }));
  registerMaintenanceRoutes(app, { ctx, db, config, csrf, send, back, wrap, flash, mailing, ai });
  const saveFeeds = (feeds) => { saveLocalSettings(ctx.config.searchPaths, { feeds }); reloadSearch(); };
  app.post('/agregateurs/flux/ajouter', wrap(async (req, res) => {
    const { feeds: added, errors } = parseFeedInput(String(req.body?.urls ?? ''), feedsOf(ctx.config));
    if (!added.length) return back(res, '/agregateurs#flux', errors.length ? errors.join(' ; ') : 'Collez au moins une adresse de flux (https://…).', true);
    saveFeeds([...feedsOf(ctx.config), ...added]);
    const probes = await Promise.all(added.map((f) => probeFeed(ctx.config, f, { fetchImpl: aggregators.fetchImpl })));
    const sum = added.map((f, k) => `${f.name} : ${probes[k].message}`).join(' · ');
    ctx.logger?.log({ source: 'aggregators', action: 'feed.add', result: nb`${added.length} flux ajouté(s)` });
    back(res, '/agregateurs#flux', `${added.length} flux ajouté${added.length > 1 ? 's' : ''}. ${sum}${errors.length ? `. Ignoré : ${errors.join(' ; ')}` : ''}`, probes.every((x) => !x.ok));
  }));
  const feedAt = (req, res) => {
    const f = feedsOf(ctx.config)[Number(req.params.i)];
    if (!f) back(res, '/agregateurs#flux', 'Flux introuvable.', true);
    return f ?? null;
  };
  app.post('/agregateurs/flux/:i/toggle', wrap((req, res) => {
    if (!feedAt(req, res)) return;
    saveFeeds(feedsOf(ctx.config).map((f, k) => (k === Number(req.params.i) ? { ...f, enabled: f.enabled === false } : f)));
    back(res, '/agregateurs#flux', 'Flux mis à jour.');
  }));
  app.post('/agregateurs/flux/:i/test', wrap(async (req, res) => {
    const f = feedAt(req, res);
    if (!f) return;
    const r = await probeFeed(ctx.config, f, { fetchImpl: aggregators.fetchImpl });
    back(res, '/agregateurs#flux', `${f.name} : ${r.message}${r.sample.length ? `, par exemple ${r.sample.slice(0, 3).join(' ; ')}` : ''}`, !r.ok);
  }));
  app.post('/agregateurs/flux/:i/supprimer', wrap((req, res) => {
    const f = feedAt(req, res);
    if (!f) return;
    saveFeeds(feedsOf(ctx.config).filter((_, k) => k !== Number(req.params.i)));
    back(res, '/agregateurs#flux', `Flux « ${f.name} » supprimé.`);
  }));
  const siteReading = registerSitesRoutes(app, { ctx, db, back, wrap, aggregators, reloadSearch });
  // agrégateurs « scraper » (Choisir le service public, Emploi-Territorial) : activation, test (1 page, rien d'enregistré), âge maximal propre
  const scraperOf = (req, res) => {
    const sc = SCRAPERS.find((x) => x.id === req.params.id);
    if (!sc) res.status(404).send('Agrégateur inconnu');
    return sc;
  };
  app.post('/agregateurs/source/:id/toggle', wrap((req, res) => {
    const sc = scraperOf(req, res);
    if (!sc) return;
    const on = ctx.config.search.sources?.[sc.key]?.enabled === true;
    saveLocalSettings(ctx.config.searchPaths, { sources: { [sc.key]: { enabled: !on } } });
    reloadSearch();
    back(res, '/agregateurs', `${sc.label} ${on ? 'désactivé' : 'activé'}.`);
  }));
  app.post('/agregateurs/source/:id/test', wrap(async (req, res) => {
    const sc = scraperOf(req, res);
    if (!sc) return;
    const r = await probeScraper(ctx.config, sc.id, { fetchImpl: aggregators.fetchImpl, sleep: aggregators.sleep });
    back(res, '/agregateurs', `${sc.label} : ${r.message}.`, !r.ok);
  }));
  // JobSpy : un seul formulaire (activation, sites, volumes) ; volumes vides = aucune limite ajoutée
  app.post('/agregateurs/jobspy/installer', wrap(async (req, res) => {
    if (req.body?.confirm !== 'on') return back(res, '/agregateurs#jobspy', 'Cochez la case de confirmation pour installer JobSpy.', true);
    const r = await (aggregators.jobspyInstall ?? installJobspy)(ctx.config);
    resetJobspyDetection();
    resetAsyncDetection();
    ctx.logger?.log({ source: 'web', action: 'jobspy.install', result: r.ok ? 'installé' : 'échec' });
    back(res, '/agregateurs#jobspy', r.message, !r.ok);
  }));
  app.post('/agregateurs/jobspy', wrap((req, res) => {
    const b = req.body ?? {};
    const on = b.s_jobspy === 'on';
    const sites = JOBSPY_SITES.map(([k]) => k).filter((k) => b[`js_site_${k}`] === 'on');
    try {
      if (on && ctx.config.search.sources?.jobspy?.enabled !== true) {
        const d = detectJs(ctx.config);
        if (d.state !== 'ready') throw new Error(`JobSpy : ${d.reason}. Cliquez d’abord sur « Installer JobSpy ».`);
      }
      if (on && !sites.length) throw new Error('JobSpy : gardez au moins un site.');
      const volumes = { resultsWanted: limitValue(b.js_resultsWanted, 'JobSpy, résultats par site'), maxQueries: limitValue(b.js_maxQueries, 'JobSpy, recherches par exécution'), delayMs: limitValue(b.js_delayMs, 'JobSpy, pause entre recherches (ms)') };
      saveLocalSettings(ctx.config.searchPaths, { sources: { jobspy: { enabled: on, ...(sites.length ? { sites } : {}), ...volumes } } });
    } catch (e) {
      return back(res, '/agregateurs#jobspy', e.message, true);
    }
    reloadSearch();
    back(res, '/agregateurs#jobspy', on ? 'JobSpy activé : réglages enregistrés.' : 'JobSpy désactivé : réglages enregistrés.');
  }));
  // âge maximal des offres, site par site (vide = réglage général)
  app.post('/agregateurs/ages', wrap((req, res) => {
    const sources = {};
    for (const k of AGE_KEYS) {
      if (req.body?.[`age_${k}`] === undefined) continue;
      const v = String(req.body[`age_${k}`]).trim();
      const days = v === '' ? null : Number(v.replace(',', '.'));
      if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 90)) return back(res, '/agregateurs#ages', 'Âge des offres : entier de 1 à 90 jours, ou vide.', true);
      sources[k] = { maxAgeDays: days };
    }
    saveLocalSettings(ctx.config.searchPaths, { sources });
    reloadSearch();
    back(res, '/agregateurs#ages', 'Âge des offres enregistré.');
  }));
  app.post('/agregateurs/:id/toggle', wrap((req, res) => {
    const api = JOB_APIS.find((a) => a.id === req.params.id);
    if (!api) return res.status(404).send('Source inconnue');
    const on = ctx.config.search.sources?.[api.id]?.enabled !== false;
    saveLocalSettings(ctx.config.searchPaths, { sources: { [api.id]: { enabled: !on } } });
    reloadSearch();
    back(res, `/agregateurs#${api.id}`, `${api.label} ${on ? 'désactivé' : 'activé'}.`);
  }));
  app.post('/agregateurs/:id/save', wrap(async (req, res) => {
    const api = JOB_APIS.find((a) => a.id === req.params.id);
    if (!api) return res.status(404).send('Source inconnue');
    const values = {};
    for (const [key] of api.fields) {
      const v = String(req.body?.[key] ?? '').trim();
      if (v) values[key] = v;
    }
    if (Object.keys(values).length !== api.fields.length && !api.ready(ctx.config)) return back(res, `/agregateurs#${api.id}`, `${api.label} : renseignez tous les champs.`, true);
    if (!Object.keys(values).length) return back(res, `/agregateurs#${api.id}`, 'Rien à enregistrer (champs vides : valeurs actuelles conservées).');
    applyKeys(values);
    reloadSearch();
    const r = await probeJobApi(ctx.config, api.id, { fetchImpl: aggregators.fetchImpl });
    ctx.logger?.log({ source: 'aggregators', action: 'api.connect', result: `${api.label} : ${r.fallback ? 'API en échec, site public utilisé' : r.ok ? 'connecté' : 'échec du test'}` });
    back(res, `/agregateurs#${api.id}`, r.fallback ? `Clés enregistrées. ${r.message}.` : r.ok ? `${api.label} connecté : ${r.message}.` : `Clés enregistrées, mais le test a échoué : ${r.message}`, !r.ok);
  }));
  app.post('/agregateurs/:id/test', wrap(async (req, res) => {
    const api = JOB_APIS.find((a) => a.id === req.params.id);
    if (!api) return res.status(404).send('Source inconnue');
    const r = await probeJobApi(ctx.config, api.id, { fetchImpl: aggregators.fetchImpl });
    back(res, `/agregateurs#${api.id}`, r.ok ? `${api.label} : ${r.message}.` : `${api.label} : ${r.message}`, !r.ok);
  }));
  app.post('/agregateurs/:id/disconnect', wrap((req, res) => {
    const api = JOB_APIS.find((a) => a.id === req.params.id);
    if (!api) return res.status(404).send('Source inconnue');
    applyKeys(Object.fromEntries(api.fields.map(([k]) => [k, null])));
    back(res, `/agregateurs#${api.id}`, `${api.label} : les clés ont été retirées de cet ordinateur. Les offres sont désormais lues sur le site public.`);
  }));

  // — Recherche : actualiser (même pipeline que le terminal) puis consulter les mêmes vues que `candidature` → Recherche.
  //   La recherche tourne en arrière-plan ; la page se rafraîchit seule (balise meta refresh, aucun script) tant qu'elle dure.
  let searchJob = { state: 'idle', stage: null, sources: [], summary: null, error: null };
  ctx.searchBusy = () => searchJob.state === 'running'; // le contrôle de santé en arrière-plan attend la fin d'une recherche
  const runSearchJob = (targetIds = null) => {
    searchJob = { state: 'running', stage: 'collect', sources: [], summary: null, error: null, startedAt: Date.now(), mode: config.search.mode, targetIds, cancelRequested: false, followUp: null, collected: null };
    const job = searchJob;
    // la recherche est TERMINÉE dès que les sources sont interrogées et les offres triées localement ; l'analyse IA et les brouillons
    // continuent ensuite en arrière-plan (affichés à part, sans rafraîchissement de la page)
    const summaryOf = (c, extra = {}) => {
      const ids = c.inserted;
      const scores = ids.length ? db.prepare(`SELECT match_score s FROM job_offers WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((x) => x.s ?? 0) : [];
      return { fresh: ids.length, excellent: scores.filter((x) => x >= config.scoreGood).length, good: scores.filter((x) => x >= config.scoreReview && x < config.scoreGood).length, discarded: c.rejected + scores.filter((x) => x < config.scoreReview).length, prepared: 0, errors: c.errors, alreadyTreated: c.alreadyTreated ?? 0, ...extra };
    };
    const finish = () => {
      if (job.finished) return;
      job.finished = true;
      try { db.prepare("DELETE FROM state WHERE key = 'search_stale'").run(); } catch { /* état absent */ }
      job.state = 'done';
      job.durationMs = Date.now() - job.startedAt;
      if (job.stage === 'score' && job.stageStartedAt && !job.scoreMs) job.scoreMs = Date.now() - job.stageStartedAt;
      try { recordTiming(db, job); } catch { /* durées facultatives */ }
      if (job.collected) job.summary = summaryOf(job.collected);
      ctx.logger?.log({ source: 'web', action: 'search.run', result: `${job.summary?.fresh ?? 0} nouvelles offres` });
    };
    const followUpLabel = { score: 'Tri des offres…', refine: 'Analyse IA des offres prometteuses (en arrière-plan)…', prepare: 'Préparation des brouillons CV + lettre (en arrière-plan)…', notify: 'Notifications…' };
    // seules les sources réellement interrogées sont affichées (une source sans identifiants est ignorée en silence, détail dans le journal)
    const progress = {
      stage: (st) => {
        if (job.stage === 'score' && job.stageStartedAt) job.scoreMs = Date.now() - job.stageStartedAt; // durée du tri local, pour l'estimation des prochaines recherches
        job.stage = st;
        job.stageStartedAt = Date.now();
        job.scoring = null;
        if (st === 'refine' || st === 'prepare' || st === 'notify') {
          finish();
          job.followUp = followUpLabel[st] ?? null;
        }
      },
      collected: (c) => { job.collected = c; },
      scored: (done, total) => { job.scoring = { done, total }; },
      source: (e) => {
        if (e.state === 'skip' || job.cancelRequested) return;
        const i = job.sources.findIndex((x) => x.name === e.name);
        if (i >= 0) job.sources[i] = e;
        else job.sources.push(e);
      },
    };
    // annulation : l'état passe tout de suite à « annulée » ; le traitement en cours s'arrête au prochain point de contrôle, sans rien enregistrer
    progress.cancelled = () => job.cancelRequested;
    Promise.resolve()
      .then(() => { try { detectJs(ctx.config); } catch { /* détection facultative */ } return settleDetections(); }) // une source encore « en vérification » ne doit pas être écartée
      .then(() => (search.runPipeline ?? runSearchPipeline)(ctx, { progress, targetIds: searchJob.targetIds ?? null, verifyLinks: true }))
      .then((r) => {
        if (job.cancelRequested || r.cancelled) return;
        finish();
        job.summary = summaryOf(r.collected, { prepared: r.prepared ?? 0 });
        job.followUp = r.prepared ? (r.prepared > 1 ? `${r.prepared} dossiers (CV et lettre) prêts à relire` : '1 dossier (CV et lettre) prêt à relire') : null;
      })
      .catch((e) => {
        if (job.cancelRequested) return;
        if (job.finished) {
          // la recherche était déjà terminée : seule l'analyse en arrière-plan a échoué
          job.followUp = `Analyse IA interrompue : ${e.message} (détail dans le journal)`;
          ctx.logger?.log({ source: 'web', action: 'search.followup', result: `échec à l'étape ${job.stage}`, error: e });
          return;
        }
        const where = { collect: 'interrogation des sources', score: 'tri des offres', refine: 'analyse IA des offres prometteuses', prepare: 'préparation des brouillons', notify: 'notifications' }[job.stage];
        job.state = 'error';
        job.error = `${e.message}${where ? ` (étape : ${where} ; détail dans le journal)` : ''}`;
        job.durationMs = Date.now() - job.startedAt;
        ctx.logger?.log({ source: 'web', action: 'search.run', result: `échec à l'étape ${job.stage}`, error: e });
      });
  };
  ctx.runSearchJob = () => { if (searchJob.state !== 'running') runSearchJob(); }; // utilisé par la recherche quotidienne (rattrapage)
  app.post('/recherche/annuler', (req, res) => {
    if (searchJob.state !== 'running') return back(res, '/', 'Aucune recherche en cours.', true);
    searchJob.cancelRequested = true;
    searchJob.state = 'cancelled';
    searchJob.durationMs = Date.now() - searchJob.startedAt;
    ctx.logger?.log({ source: 'web', action: 'search.cancel', result: 'recherche annulée par l’utilisateur' });
    back(res, '/', 'Recherche annulée : aucune offre ne sera enregistrée.');
  });
  app.post('/recherche/lancer', (req, res) => {
    if (searchJob.state === 'running') return back(res, '/', 'Une recherche est déjà en cours.', true);
    // métiers choisis pour cette recherche (aucun coché = tous les métiers)
    const known = new Set((ctx.config.search.targets ?? []).map((t) => t.id));
    const metiers = [].concat(req.body?.metier ?? []).map(String).filter((id) => known.has(id));
    runSearchJob(metiers.length ? metiers : null);
    const label = metiers.length ? ` pour ${metiers.map((id) => (ctx.config.search.targets ?? []).find((t) => t.id === id)?.label ?? id).join(' + ')}` : '';
    back(res, '/', `Recherche lancée${label} : vous pouvez continuer à naviguer.`);
  });
  // — Suivi des candidatures : tout le parcours, étape par étape
  // État du suivi automatique : une messagerie lisible (lecture seule) est nécessaire pour détecter les réponses des recruteurs
  const trackingStatus = () => {
    let accounts = [];
    try { accounts = hub().list().map(accountView); } catch { /* aucun compte */ }
    const legacy = mailingState(ctx.config);
    const live = accounts.filter((a) => a.enabled && !a.needsReauth && !a.lastError);
    const broken = accounts.filter((a) => a.enabled && (a.needsReauth || a.lastError));
    const legacyOk = legacy.imap.configured || legacy.web.connected;
    const syncs = accounts.map((a) => a.lastSyncAt).filter(Boolean).sort();
    const last = db.prepare("SELECT MAX(COALESCE(received_at, processed_at)) d FROM email_events").get().d;
    const lastSync = syncs.at(-1) ?? last ?? null;
    const ageH = lastSync ? (Date.now() - new Date(lastSync)) / 3600_000 : null;
    const sent = db.prepare("SELECT COUNT(*) c FROM applications WHERE status IN ('APPLIED','INTERVIEW')").get().c;
    let level = 'ok';
    let message = `Suivi automatique actif : les réponses des recruteurs sont détectées dans ${live.length ? live.map((a) => a.address).join(', ') : 'votre messagerie'}.`;
    if (!live.length && !legacyOk && !broken.length) { level = 'none'; message = 'Aucune messagerie connectée : connectez votre e-mail (lecture seule) pour suivre automatiquement les réponses des recruteurs, entretiens et refus.'; }
    else if (broken.length && !live.length) { level = 'broken'; message = `Reconnectez votre messagerie (${broken.map((a) => a.address).join(', ')}) : ${broken[0].needsReauth ? 'la connexion a expiré' : broken[0].lastError}. Sans cela, les réponses ne sont plus récupérées.`; }
    else if (broken.length) { level = 'partial'; message = `Une messagerie est à reconnecter (${broken.map((a) => a.address).join(', ')}) : ses réponses ne sont plus récupérées.`; }
    else if (ageH !== null && ageH > 48 && sent) { level = 'stale'; message = `Dernière relève des e-mails il y a ${Math.floor(ageH / 24)} jours : vérifiez la connexion de votre messagerie pour ne rien manquer.`; }
    return { level, message, lastSync, sent };
  };
  registerSuiviRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash, idOf, startLetterJob, letterRunning: (id) => letterJobs.get(id)?.state === 'running', ensureReady, hooks, allowAppJs, trackingStatus, recentReplies, sentApplications, banner: () => sentBannerHtml() });
  registerReponsesRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash, idOf, allowAppJs });
  registerFicheRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash, idOf, allowAppJs });
  registerOrganisationRoutes(app, { ctx, db, csrf, send, back, wrap, flash, allowAppJs });
  registerRechercheRoutes(app, { db, cfg, csrf, send, back, wrap, flash });
  registerPlanificationRoutes(app, { ctx, db, csrf, send, back, wrap, flash });
  registerEvidenceRoutes(app, { ctx, db, csrf, send, back, wrap, flash });
  registerEntreprisesRoutes(app, { ctx, db, config, csrf, send, back, wrap, flash, idOf });
  registerIntakeRoutes(app, { ctx, csrf, send, back, wrap, flash, hooks });
  const experimental = registerExperimentalRoutes(app, { ctx, db, csrf, send, back, wrap, flash });
  registerPhoneRoutes(app, { ctx, csrf, send, back, wrap, flash });
  registerReviewRoutes(app, { ctx, db, csrf, send, back, wrap, flash, allowAppJs, hooks, before: experimental.tick });

  // — Réglages de la recherche (écrits dans data/search.local.json)
  const effectiveForForm = () => {
    const base = JSON.parse(fs.readFileSync(ctx.config.searchPaths.basePath, 'utf8'));
    const local = fs.existsSync(ctx.config.searchPaths.localPath) ? JSON.parse(fs.readFileSync(ctx.config.searchPaths.localPath, 'utf8')) : {};
    const allTargets = (local.targets ?? base.targets ?? []).map((t) => ({ ...(base.targets ?? []).find((b) => b.id === t.id), ...t }));
    for (const b of base.targets ?? []) if (!allTargets.some((t) => t.id === b.id)) allTargets.push(b);
    return { ...ctx.config.search, allTargets, baseTargets: (base.targets ?? []).map((t) => t.id) };
  };
  // — Métiers ciblés (web) : ajout, édition, suppression, ordre, suggestions IA VALIDÉES avant enregistrement
  let metierSuggestions = [];
  const relatedTitles = {}; // métier → intitulés voisins proposés (affichés jusqu'à ajout ou rechargement)
  const metierBack = (req, res, msg, err = false) => back(res, '/settings', msg, err);
  const metierList = () => (effectiveForForm().allTargets ?? []).map((t) => t.id);
  app.post('/settings/metiers/ajouter', wrap((req, res) => {
    const label = String(req.body.new_label ?? '').replace(/\s+/g, ' ').trim();
    if (!label) return metierBack(req, res, 'Donnez un nom au métier.', true);
    const lines = (v) => String(v ?? '').split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
    const titles = lines(req.body.new_titles);
    const id = uniqueMetierId(label, effectiveForForm().allTargets ?? []);
    saveLocalSettings(ctx.config.searchPaths, { targets: [{ id, label, enabled: true, titles: titles.length ? titles : [label.toLowerCase()] }] });
    reloadSearch();
    metierBack(req, res, `Métier « ${label} » ajouté. Associez-lui un CV de référence et une lettre dans Documents.`);
  }));
  app.post('/settings/metiers/:id/supprimer', wrap((req, res) => {
    const t = (ctx.config.search.targets ?? []).find((x) => x.id === req.params.id) ?? effectiveForForm().allTargets.find((x) => x.id === req.params.id);
    if (!t) return metierBack(req, res, 'Métier introuvable.', true);
    const base = JSON.parse(fs.readFileSync(ctx.config.searchPaths.basePath, 'utf8')).targets ?? [];
    if (base.some((b) => b.id === t.id)) return metierBack(req, res, `« ${t.label} » fait partie des métiers de base : décochez-le pour le désactiver.`, true);
    saveLocalSettings(ctx.config.searchPaths, { removeTargets: [t.id] });
    reloadSearch();
    metierBack(req, res, `Métier « ${t.label} » supprimé (ses CV et lettres associés restent dans Mon profil).`);
  }));
  app.post('/settings/metiers/:id/ordre', wrap((req, res) => {
    const ids = metierList();
    const i = ids.indexOf(req.params.id);
    const j = req.body.dir === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= ids.length) return metierBack(req, res, 'Déjà à cette position.', true);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorderTargets(ctx.config.searchPaths, ids);
    reloadSearch();
    metierBack(req, res, 'Ordre des métiers mis à jour.');
  }));
  app.post('/settings/metiers/suggerer', wrap(async (req, res) => {
    let profile;
    try {
      profile = await Lib.ensureProfile(ctx);
    } catch (e) {
      return metierBack(req, res, e.message, true);
    }
    if (!profile) return metierBack(req, res, 'Ajoutez d’abord un CV : les propositions viennent de votre profil.', true);
    const r = await suggestTargets({ llm: ctx.llm, profile, search: ctx.config.search });
    metierSuggestions = r.suggestions;
    metierBack(req, res, r.suggestions.length ? nb`${r.suggestions.length} proposition(s) (${r.by === 'ai' ? 'IA, fondées sur vos CV' : 'intitulés de votre profil, IA indisponible'}). Vérifiez-les puis ajoutez celles qui vous conviennent.` : profile.experiences.length || profile.headline ? 'Aucune nouvelle proposition : vos métiers couvrent déjà votre profil.' : 'Aucun intitulé de poste n’a pu être lu dans votre CV : ajoutez une expérience dans Mon profil, ou connectez une IA.');
  }));
  const textLines = (v) => String(v ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  // intitulés voisins proposés par l'IA pour UN métier : affichés, jamais ajoutés sans case cochée
  app.post('/settings/metiers/:id/intitules-proposes', wrap(async (req, res) => {
    const target = (ctx.config.search.targets ?? []).find((x) => x.id === req.params.id);
    if (!target) return metierBack(req, res, 'Métier introuvable.', true);
    const r = await suggestRelatedTitles({ llm: ctx.llm, target: { ...target, titles: textLines(req.body[`t_${target.id}_titles`]) } });
    relatedTitles[target.id] = r.titles;
    metierBack(req, res, r.titles.length ? nb`${r.titles.length} intitulé(s) voisin(s) proposé(s). Cochez ceux à ajouter.` : 'Aucun intitulé voisin proposé (IA indisponible ou rien de pertinent).');
  }));
  // ajoute les intitulés voisins COCHÉS (les intitulés déjà saisis dans le formulaire sont conservés)
  app.post('/settings/metiers/:id/intitules', wrap((req, res) => {
    const target = (ctx.config.search.targets ?? []).find((x) => x.id === req.params.id);
    if (!target) return metierBack(req, res, 'Métier introuvable.', true);
    const picked = [].concat(req.body[`rel_${target.id}`] ?? []).map((x) => String(x).trim()).filter(Boolean);
    if (!picked.length) return metierBack(req, res, 'Cochez au moins un intitulé.', true);
    const titles = [...new Set([...textLines(req.body[`t_${target.id}_titles`]), ...picked])];
    saveLocalSettings(ctx.config.searchPaths, { targets: [{ id: target.id, titles }] });
    relatedTitles[target.id] = (relatedTitles[target.id] ?? []).filter((x) => !picked.includes(x));
    reloadSearch();
    metierBack(req, res, nb`${picked.length} intitulé(s) ajouté(s) à « ${target.label ?? target.id} ».`);
  }));
  app.post('/settings/metiers/suggestion/:n/ajouter', wrap((req, res) => {
    const s = metierSuggestions[Number(req.params.n)];
    if (!s) return metierBack(req, res, 'Proposition introuvable (relancez les propositions).', true);
    // la proposition est ajoutée TELLE QUE VOUS L'AVEZ VUE, éventuellement modifiée dans le formulaire « Ajouter un métier »
    const label = String(req.body.label ?? s.label).trim() || s.label;
    const titles = (req.body.titles ? String(req.body.titles).split(/\r?\n|,/) : s.titles).map((x) => String(x).trim()).filter(Boolean);
    const id = uniqueMetierId(label, effectiveForForm().allTargets ?? []);
    saveLocalSettings(ctx.config.searchPaths, { targets: [{ id, label, enabled: true, titles }] });
    reloadSearch();
    metierSuggestions = metierSuggestions.filter((_, k) => k !== Number(req.params.n));
    metierBack(req, res, `Métier « ${label} » ajouté.`);
  }));
  /** Réglages imposés par le fichier de configuration : la page le dit, au lieu de laisser croire qu'un changement est pris en compte. */
  const FORCED = { MAX_DISTANCE_KM: 'distance maximale', HOME_CITY: 'point de départ', INCLUDE_REMOTE: 'télétravail', UNKNOWN_LOCATION: 'lieu inconnu', SEARCH_TARGETS: 'métiers', MAX_AGE_DAYS: 'âge des offres' };
  const settingsStatus = (search) => ({ metierSuggestions, relatedTitles, baseTargets: search.baseTargets, forced: Object.entries(FORCED).filter(([k]) => (mailing.env ?? process.env)[k]).map(([, l]) => l), targetLinks: Object.fromEntries((ctx.config.search.targets ?? []).map((t) => [t.id, { cv: Lib.topResumeFor(ctx, t.id), model: Lib.modelForTarget(ctx.config.dataDir, t.id) }])), communes: [...new Set(Object.values(COMMUNES).map((c) => c.name))].sort(), homeKnown: Boolean(resolveHome(ctx.config.search.location)) });
  app.get('/aide', (_req, res) => send(res, V.aidePage()));
  app.get('/theme/:mode', (req, res) => {
    const mode = req.params.mode;
    if (mode === 'auto') res.clearCookie('theme', { path: '/' });
    else if (['dark', 'light'].includes(mode)) res.cookie('theme', mode, { path: '/', maxAge: 365 * 86400_000, sameSite: 'lax', httpOnly: true });
    // retour à la page d'origine (même site seulement)
    let back = '/';
    try { const p = new URL(req.get('referer') ?? '', `http://${req.get('host') ?? 'localhost'}`); if (p.host === req.get('host')) back = p.pathname + p.search; } catch { /* pas de page d'origine */ }
    redirectLocal(res, back, 303);
  });
  // réglage « Affichage » : suivre l'ordinateur (défaut, bouton visible) ou un seul mode (bouton masqué)
  app.post('/reglages/affichage', wrap((req, res) => {
    const choice = String(req.body?.mode ?? '');
    if (!['auto', 'dark', 'light'].includes(choice)) return back(res, '/reglages/affichage', 'Choix d’affichage inconnu.', true);
    const year = { path: '/', maxAge: 365 * 86400_000, sameSite: 'lax', httpOnly: true };
    if (choice === 'auto') {
      res.clearCookie('theme', { path: '/' });
      res.clearCookie('themebtn', { path: '/' });
      return back(res, '/reglages/affichage', 'Affichage : suit l’ordinateur, bouton visible dans la barre du haut.');
    }
    res.cookie('theme', choice, year);
    res.cookie('themebtn', 'off', year);
    back(res, '/reglages/affichage', `Affichage : toujours en mode ${choice === 'dark' ? 'nuit' : 'jour'} (bouton masqué).`);
  }));
  app.get('/reglages/affichage', (req, res) => {
    const current = themeButtonOn(req) ? 'auto' : (themeOf(req) ?? 'auto');
    send(res, V.affichagePage({ csrf, current, ...flash(req) }));
  });
  app.get('/reglages/objectif', (req, res) => send(res, V.goalPage({ goal: goalProgress(db, ctx.config), csrf, ...flash(req) })));
  app.post('/reglages/objectif', wrap((req, res) => {
    try {
      saveGoal(db, { count: req.body?.count, per: String(req.body?.per ?? ''), show: req.body?.show === 'on' });
    } catch (e) {
      return back(res, '/reglages/objectif', e.message, true);
    }
    back(res, '/reglages/objectif', 'Objectif enregistré.');
  }));
  /** État de chaque réglage, en quelques mots, pour l'accueil « Réglages ». Une lecture qui échoue n'empêche jamais la page de s'afficher. */
  const settingsStates = () => {
    const safe = (fn, fallback = {}) => { try { return fn(); } catch { return fallback; } };
    const n = (count, one, many = `${one}s`) => `${count} ${count > 1 ? many : one}`;
    const search = ctx.config.search;
    const active = (search.targets ?? []).filter((t) => t.enabled !== false).length;
    const loc = search.location ?? {};
    return {
      search: { status: `${n(active, 'métier')}, ${loc.home ? `${loc.home}${loc.maxDistanceKm ? ` (${loc.maxDistanceKm} km)` : ''}` : 'zone à choisir'}`, ok: active > 0 && Boolean(loc.home) },
      schedule: safe(() => { const x = loadSchedule(ctx.config.dataDir); return x.enabled ? { status: `chaque jour à ${x.time.replace(/^0?(\d+):/, '$1 h ').replace(/ 00$/, '')}`, ok: true } : { status: 'éteinte' }; }),
      sites: safe(() => { const x = aggregatorsSummary(ctx.config, { detect: detectJs }); const paused = sitesView(ctx.config).filter((y) => y.enabled && y.refused).length; return { status: x.connected ? `${x.connected} en service${paused ? `, ${paused} en pause` : ''}` : 'aucun en service', ok: x.connected > 0 }; }),
      sends: safe(() => { const x = sendSettings(ctx); return { status: `${x.dailyMax} par jour${x.paused ? ', en pause' : ''}${x.trial ? ', mode essai' : ''}`, ok: !x.paused }; }),
      documents: safe(() => { const cv = Lib.resumeRows(ctx).length; const letters = Lib.listLetterModels(ctx.config.dataDir).length; return { status: `${cv ? n(cv, 'CV', 'CV') : 'aucun CV'} · ${letters ? n(letters, 'modèle de lettre', 'modèles de lettre') : 'lettre par défaut'}`, ok: cv > 0 }; }),
      profile: safe(() => (loadProfile(db) ? { status: 'prêt', ok: true } : { status: 'à construire', ok: false })),
      evidence: safe(() => { const x = listEvidence(db).length; return x ? { status: n(x, 'réalisation'), ok: true } : { status: 'aucune' }; }),
      ai: safe(() => { const x = ctx.llm?.engines ? aiView().connected.length : 0; return x ? { status: n(x, 'connectée'), ok: true } : { status: 'aucune' }; }),
      mail: safe(() => { const list = allAccounts(); const bad = list.filter((a) => a.needsReauth).length; return { status: `${bad ? `${n(bad, 'compte')} à reconnecter` : list.length ? n(list.length, 'compte') : 'aucun compte'}`, ok: bad ? false : list.length ? true : undefined }; }),
    };
  };
  app.get('/reglages', (req, res) => {
    const current = themeButtonOn(req) ? 'auto' : (themeOf(req) ?? 'auto');
    const st = settingsStates();
    // sans aucune source, chercher ne donne rien : à régler d'abord ; même calcul que l'état affiché sur la carte
    const all = onboardingState(ctx).steps;
    const hasSource = Boolean(st.sites.ok);
    const steps = all.map((x) => (x.id === 'sources' ? { ...x, done: hasSource, required: true, title: 'Choisir vos sites d’emploi', why: 'Aucun site n’est en service : la recherche ne trouvera rien.', action: 'Choisir mes sites' } : x));
    const phone = phoneSettings(db);
    send(res, V.reglagesPage({ ...flash(req), only: req.phone ? (c) => !computerOnly(c.href) : null, steps, groups: [
      { id: 'recherche', title: 'Ma recherche', cards: [
        { href: '/settings', icon: 'target', title: 'Métiers et zone', text: 'Les postes, la distance, les contrats, l’âge des offres.', ...st.search },
        { href: '/agregateurs', icon: 'plug', title: 'Sites d’emploi', text: 'Où chercher : sites français, France Travail, pages carrière…', ...st.sites },
        { href: '/planification', icon: 'clock', title: 'Recherche quotidienne', text: 'L’heure à laquelle l’outil cherche tout seul.', ...st.schedule },
        (() => { const g = readGoal(db, ctx.config); return { href: '/reglages/objectif', icon: 'star', title: 'Objectif', text: 'Combien de candidatures envoyer, et la carte de l’accueil.', status: `${g.count} ${GOAL_PERIODS[g.per]}${g.show ? '' : ' · masqué'}` }; })(),
        { href: '/reglages/suivi', icon: 'bell', title: 'Suivi sans nouvelles', text: 'Au bout de combien de temps une candidature sans réponse sort du suivi.', status: quietLabel(quietDays(db)) },
        { href: '/a-valider', icon: 'check', title: 'Envois', text: 'Nombre par jour, pause, mode essai.', ...st.sends },
      ] },
      { id: 'documents', title: 'Mes documents', cards: [
        { href: '/documents', icon: 'file', title: 'CV et lettres', text: 'Vos CV, vos modèles de lettre, le ton.', ...st.documents },
        { href: '/profile', icon: 'user', title: 'Mon profil', text: 'Ce que l’outil sait de vous, d’après vos CV.', ...st.profile },
        { href: '/profil-candidature', icon: 'proof', title: 'Mes réalisations', text: 'Les résultats à citer dans vos lettres.', ...st.evidence },
      ] },
      { id: 'connexions', title: 'Connexions', cards: [
        { href: '/comptes', icon: 'mail', title: 'Comptes e-mail', text: 'Suivre les réponses des recruteurs, préparer et envoyer vos candidatures.', ...st.mail },
        { href: '/ia', icon: 'spark', title: 'Intelligence artificielle', text: 'Quelle IA écrit vos lettres, et ses limites.', ...st.ai },
        req.phone ? { href: '/telephone', icon: 'phone', title: 'Ce téléphone', text: 'Ajouter l’icône à l’écran d’accueil, délier l’appareil.' }
          : { href: '/reglages/telephone', icon: 'phone', title: 'Téléphone', text: 'Ouvrir l’application sur un iPhone ou un Android.', status: phone.enabled ? nb`${phone.devices.length} appareil(s) relié(s)` : 'éteint', ok: phone.enabled || undefined },
      ] },
    ], advanced: [
      { href: '/reglages/affichage', icon: 'contrast', title: 'Affichage', text: 'Clair, foncé, ou comme l’ordinateur.', status: current === 'auto' ? 'suit l’ordinateur' : current === 'dark' ? 'toujours foncé' : 'toujours clair' },
      { href: '/maj', icon: 'update', title: 'Mise à jour', text: 'Installer la dernière version.', status: `version ${V.APP_VERSION}` },
      { href: '/diagnostic', icon: 'pulse', title: 'Diagnostic', text: 'Vérifier que tout fonctionne.' },
      { href: '/logs', icon: 'list', title: 'Journal', text: 'Ce que l’outil a fait, et quand.' },
      { href: '/aide', icon: 'help', title: 'Aide', text: 'Comment ça marche.' },
      { href: '/reglages/experimental', icon: 'flask', title: 'Expérimental', text: 'Envoi par lot, remplissage de formulaires.', status: expSettings(db).auto ? 'envoi sans relecture activé' : '', ok: false },
      { href: '/configuration', icon: 'tool', title: 'Configuration avancée', text: 'Adresse pour les notifications, seuils, cas particuliers.' },
    ], danger: { href: '/reglages/effacer', icon: 'trash', title: 'Effacer des données', text: req.phone ? 'Vider la liste d’offres.' : 'Vider la liste d’offres, ou tout effacer.' } }));
  });

  // ancienne page des alertes e-mail (retirée) : les favoris mènent aux comptes
  app.get('/alertes', (_req, res) => res.redirect(301, '/comptes'));

  // récupérer l'annonce complète d'une offre : lecture polie, sinon VOTRE navigateur (fenêtre visible, vérification passée par vous)
  app.post('/offer/:id/enrichir', wrap(async (req, res) => {
    const id = idOf(req);
    const here = `/offer/${id}`;
    if (!db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(id)) return back(res, '/', 'Offre introuvable', true);
    const viaBrowser = req.body?.via === 'navigateur';
    if (!viaBrowser) {
      const r = await enrichOne(ctx, id, {});
      if (r.ok) {
        await scorePending(ctx, { only: [id] });
        return back(res, here, 'Annonce récupérée et réévaluée.');
      }
      return back(res, here, `Lecture automatique impossible (${r.reason}). Essayez « Ouvrir dans mon navigateur », le marque-page (page « Ajouter une offre ») ou le collage ci-dessous.`, true);
    }
    const row = db.prepare('SELECT url FROM job_offers WHERE id = ?').get(id);
    if (!row?.url) return back(res, here, 'Cette offre n’a pas de lien vers l’annonce.', true);
    try {
      const page = await readInBrowser(ctx.config, row.url, aggregators.browser ?? {});
      applyAd(db, id, { description: page.text, company: undefined }, 'navigateur');
    } catch (e) {
      return back(res, here, e.message, true);
    }
    await scorePending(ctx, { only: [id] });
    back(res, here, 'Annonce lue dans votre navigateur et réévaluée.');
  }));

  // marque-page : aperçu (aucune écriture), puis enregistrement avec jeton CSRF
  app.post('/importer-annonce', (req, res) => {
    const url = String(req.body?.url ?? '').slice(0, 2000);
    const title = String(req.body?.title ?? '').slice(0, 300);
    const text = adFromText(req.body?.text);
    if (!/^https?:\/\//i.test(url) || text.length < 40) return res.status(400).send('Annonce illisible : ouvrez une fiche d’offre puis cliquez de nouveau sur le marque-page.');
    const dup = findDuplicate(db, { url, title, company: null, location: null, description: text });
    const match = dup ? db.prepare('SELECT id, title, company FROM job_offers WHERE id = ?').get(dup.id) : null;
    send(res, V.importPage({ url, title, text, match, csrf }));
  });
  app.post('/importer-annonce/enregistrer', wrap(async (req, res) => {
    const url = safeHttpUrl(String(req.body?.url ?? ''));
    const description = adFromText(req.body?.description);
    const title = String(req.body?.title ?? '').trim();
    let id = Number(req.body?.offer_id) || null;
    try {
      if (id) completeOffer(db, id, { description, via: 'marque-page' });
      else {
        const offer = buildManualOffer({ url, title, description });
        const r = saveOffer(db, offer);
        if (r.status === 'duplicate') mergeDuplicate(db, r.id, { ...offer, raw: {} });
        id = r.id;
      }
    } catch (e) {
      return back(res, '/add', e.message, true);
    }
    await scorePending(ctx, { only: [id] });
    back(res, `/offer/${id}`, 'Annonce enregistrée et évaluée.');
  }));

  // — Mode swipe : une carte à la fois (retenir = préparer la candidature, écarter = refuser), mêmes filtres que le tableau de bord
  const SWIPE_JS = `(function(){var d=document;d.documentElement.classList.add('js');var st=d.getElementById('swipe-stack');if(!st)return;
var cards=[].slice.call(st.querySelectorAll('.swipe-card')),i=0,hist=[],busy=false,count={keep:0,pass:0,skip:0};var tok=d.querySelector('input[name=_csrf]');tok=tok&&tok.value;var u=d.getElementById('swipe-undo');
var PATH={keep:'retenir',pass:'garder',skip:'ecarter'};
function num(id,v){var e=d.getElementById(id);if(e)e.textContent=v}
function show(){cards.forEach(function(c,k){c.hidden=k!==i;c.style.transform='';c.style.opacity=''});num('swipe-left',Math.max(0,cards.length-i));num('swipe-kept',count.keep);num('swipe-later',count.pass);num('swipe-skipped',count.skip);if(u)u.hidden=!hist.length;var over=i>=cards.length;st.hidden=over;var e=d.getElementById('swipe-end');if(e)e.hidden=!over;busy=false}
function send(path,id){var b=new URLSearchParams();b.set('_csrf',tok);return fetch('/swipe/'+id+'/'+path,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','x-requested-with':'swipe'},body:b}).then(function(r){return r.json()}).catch(function(){return {ok:false}})}
function go(kind){var c=cards[i];if(!c||busy)return;busy=true;var dx=kind==='keep'?700:kind==='skip'?-700:0,dy=kind==='pass'?400:0;c.style.transform='translate('+dx+'px,'+dy+'px) rotate('+(dx/40)+'deg)';c.style.opacity='0';
send(PATH[kind],c.dataset.id);count[kind]++;hist.push({id:c.dataset.id,kind:kind});setTimeout(function(){i++;show();window.scrollTo(0,0)},220)}
st.addEventListener('submit',function(e){var k=e.target.dataset&&e.target.dataset.sort;if(!k)return;e.preventDefault();go(k)});
if(u)u.onclick=function(){var h=hist.pop();if(!h)return;i--;count[h.kind]--;send('annuler',h.id);show()};
d.addEventListener('keydown',function(e){if(e.ctrlKey||e.metaKey||e.altKey||/INPUT|TEXTAREA|SELECT/.test((e.target||{}).tagName))return;if(e.key==='ArrowRight')go('keep');else if(e.key==='ArrowLeft')go('skip')});
var sx=0,drag=false,cur=null;st.addEventListener('pointerdown',function(e){var c=e.target.closest('.swipe-card');if(!c||c.hidden||e.button>0||e.target.closest('a,button,summary,.ad'))return;cur=c;drag=true;sx=e.clientX;if(e.pointerType==='mouse'){c.setPointerCapture(e.pointerId);e.preventDefault()}c.style.transition='none'});
st.addEventListener('pointermove',function(e){if(!drag||!cur)return;var dx=e.clientX-sx;if(Math.abs(dx)<12)return;cur.style.transform='translateX('+dx+'px) rotate('+(dx/40)+'deg)';cur.querySelector('.swipe-stamp.keep').style.opacity=Math.max(0,Math.min(1,dx/120));cur.querySelector('.swipe-stamp.skip').style.opacity=Math.max(0,Math.min(1,-dx/120))});
function end(e){if(!drag||!cur)return;drag=false;var dx=e.type==='pointercancel'?0:e.clientX-sx,c=cur;cur=null;c.style.transition='';c.querySelectorAll('.swipe-stamp').forEach(function(x){x.style.opacity=0});if(dx>110)go('keep');else if(dx<-110)go('skip');else c.style.transform=''}
st.addEventListener('pointerup',end);st.addEventListener('pointercancel',end);show()})();`;
  app.get('/swipe', (req, res) => {
    const targets = (config.search.targets ?? []).filter((t) => t.enabled !== false);
    const selected = [].concat(req.query.metier ?? []).map(String).filter((id) => targets.some((t) => t.id === id));
    const originsSel = [].concat(req.query.origine ?? []).map(String).filter((k) => ORIGINS.some((o) => o.key === k));
    const period = periodOf(req.query.periode);
    const minKey = ['toutes', 'examiner', 'bonnes'].includes(req.query.min) ? req.query.min : 'toutes';
    const minScore = minKey === 'bonnes' ? config.scoreGood : minKey === 'examiner' ? config.scoreReview : 0;
    const view = buildDashboard(ctx, { periodHours: period.hours, minScore, limit: 300, nextLimit: 0 });
    const originOfCard = (x) => originOf(x.offer.source, { via: x.offer.rawMeta?.via });
    let list = [...view.today, ...view.next].filter((x) => ['DISCOVERED', 'REVIEW'].includes(x.app.status) && !x.app.kept_at); // « gardée pour plus tard » : déjà triée
    if (originsSel.length) list = list.filter((x) => originsSel.includes(originOfCard(x)));
    list = filterByPrimaryTarget(list, selected, config.search, (x) => x.offer);
    const now = new Date();
    list.sort((a, b) => (b.app.match_score ?? 0) - (a.app.match_score ?? 0) || freshnessRank(a.offer.published_at, now) - freshnessRank(b.offer.published_at, now));
    const cards = list.slice(0, 50).map((x) => ({ ...x, wants: buildBrief(ctx, x.offer.id)?.recruiterWants ?? [] }));
    const nonce = crypto.randomBytes(12).toString('base64');
    res.set('Content-Security-Policy', `${CSP}; script-src 'nonce-${nonce}'; connect-src 'self'`);
    const back = req.originalUrl.startsWith('/swipe') ? req.originalUrl : '/swipe';
    const out = V.swipePage({ cards, total: list.length, back, csrf, ...flash(req) }).toString().replace('</body>', `<script nonce="${nonce}">${SWIPE_JS}</script></body>`);
    send(res, out);
  });
  const swipeDone = (req, res, message, ok = true) => {
    if (req.get('x-requested-with') === 'swipe') return res.json({ ok, message });
    const b = String(req.body?.back ?? '');
    back(res, /^\/swipe(\?|$)/.test(b) ? b : '/swipe', message, !ok);
  };
  app.post('/swipe/:id/retenir', wrap((req, res) => {
    const id = idOf(req);
    if (!db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(id)) return swipeDone(req, res, 'Offre introuvable', false);
    startLetterJob(id, { label: 'Préparation de la candidature (CV et lettre)', work: async () => { await A.prepareApplication(ctx, id, { prepareDocuments: hooks.prepareDocuments && ((c, j) => hooks.prepareDocuments(c, j, { force: false })) }); return 'Candidature préparée : relisez la lettre, approuvez, puis postulez.'; } });
    swipeDone(req, res, 'Retenue : la candidature se prépare en arrière-plan.');
  }));
  app.post('/swipe/:id/garder', wrap((req, res) => {
    const ok = setKept(db, idOf(req), true);
    swipeDone(req, res, ok ? 'Gardée pour plus tard : elle est dans l’onglet « Gardées ».' : 'Offre introuvable', ok);
  }));
  app.post('/swipe/:id/ecarter', wrap((req, res) => {
    if (!db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(idOf(req))) return swipeDone(req, res, 'Offre introuvable', false);
    A.dismiss(ctx, idOf(req), 'écartée en triant une par une');
    swipeDone(req, res, 'Offre écartée.');
  }));
  app.post('/swipe/:id/annuler', wrap((req, res) => {
    const id = idOf(req);
    const st = db.prepare('SELECT status FROM applications WHERE job_id = ?').get(id)?.status;
    if (st === 'CLOSED') A.reopen(ctx, id);
    else setKept(db, id, false);
    swipeDone(req, res, 'Geste annulé.');
  }));
  // repartir à zéro pour la recherche : offres trouvées non candidatées retirées (confirmation demandée)
  app.post('/recherche/reinitialiser', wrap((req, res) => {
    if (req.body?.confirm !== 'on') return back(res, '/reglages/effacer', 'Cochez la case de confirmation pour vider la liste d’offres.', true);
    const r = resetSearchOffers(db);
    back(res, '/reglages/effacer', nb`Liste d’offres vidée : ${r.applications} offre(s) non candidatée(s) retirée(s). Vos candidatures en cours et envoyées, vos CV et votre profil sont conservés.`);
  }));
  app.get('/reglages/effacer', (req, res) => send(res, V.effacerPage({ resetCount: countSearchResetOffers(db), full: !req.phone, csrf, ...flash(req) })));
  app.get('/settings', (req, res) => { const search = effectiveForForm(); send(res, V.settingsPage({ search, status: settingsStatus(search), csrf, ...flash(req) })); });
  app.post('/settings', wrap((req, res) => {
    const b = req.body;
    const goBack = (msg, err) => back(res, '/settings', msg, err);
    const lines = (v) => String(v ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const num = (v) => (String(v ?? '').trim() === '' ? null : Number(String(v).replace(',', '.')));
    const patch = {
      location: { home: String(b.home ?? '').trim() || undefined, maxDistanceKm: num(b.maxDistanceKm), departments: [].concat(b.departments ?? []).map((d) => String(d).trim().toUpperCase()).filter((d) => /^(\d{2}|2[AB])$/.test(d)), includeRemote: b.includeRemote === 'on', unknownLocation: b.unknownLocation === 'drop' ? 'drop' : 'keep' },
      contractTypes: ['CDI', 'CDD', 'INTERIM', 'FREELANCE'].filter((c) => b[`c_${c}`] === 'on'),
      maxAgeDays: num(b.maxAgeDays) ?? undefined,
      // la période en heures doit suivre les jours saisis, sinon elle l'emporte (France Travail, JobSpy, alertes)
      maxAgeHours: num(b.maxAgeDays) ? Math.round(num(b.maxAgeDays) * 24) : undefined,
      targets: effectiveForForm().allTargets.map((t) => ({ id: t.id, enabled: b[`t_${t.id}_enabled`] === 'on', ...(String(b[`t_${t.id}_label`] ?? '').trim() ? { label: String(b[`t_${t.id}_label`]).trim() } : {}), titles: lines(b[`t_${t.id}_titles`]) })),
    };
    try {
      if (patch.location.maxDistanceKm != null && !Number.isInteger(patch.location.maxDistanceKm)) throw new Error('Distance maximale : entier attendu (km) ou vide');
      if (!patch.contractTypes.length) throw new Error('Choisissez au moins un type de contrat');
      saveLocalSettings(ctx.config.searchPaths, patch);
    } catch (e) {
      return goBack(e.issues ? e.issues.map((i) => i.message).join(' ; ') : e.message, true);
    }
    ctx.config.search = loadSearchConfig({ basePath: ctx.config.searchPaths.basePath, localPath: ctx.config.searchPaths.localPath });
    ctx.logger.log({ source: 'web', action: 'settings.save', result: `distance max ${ctx.config.search.location.maxDistanceKm ?? 'illimitée'} km · cibles : ${ctx.config.search.targets.map((t) => t.id).join(', ')}` });
    goBack('Réglages enregistrés : ils s’appliquent à la prochaine recherche.');
  }));

  // — Candidature envoyée hors de l'outil : saisie rapide, annonce copiée pour la retrouver, suivi (réponses, relances) comme les autres
  // — Tableau de suivi (façon tableur) : état, prochaine étape, actions rapides, agenda, export CSV
  const trackingRows = () => db.prepare(`SELECT a.id, a.job_id, a.status, a.company, a.job_title, a.applied_at, a.response_at, a.call_at, a.interview_at, a.interview_place, a.relance_at, a.relance_decision, a.notes, j.source, j.url, j.raw, ${CONTACT_COLUMNS}
    FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL OR a.status IN ('APPLIED','INTERVIEW','OFFER','REJECTED') ORDER BY COALESCE(a.applied_at, a.updated_at) DESC`).all()
    .map((r) => {
      const state = trackerState(r);
      const title = `${r.job_title ?? 'Candidature'} · ${r.company ?? ''}`.trim();
      const description = `Candidature : ${r.job_title ?? ''} chez ${r.company ?? ''}`;
      const origin = originLabel(originOf(r.source, { via: safeJson(r.raw, {}).via }));
      const links = r.interview_at ? calendarLinks({ title: `Entretien : ${title}`, start: r.interview_at, place: r.interview_place ?? '', description }) : {};
      return { ...r, origin, state, title, links };
    });
  app.post('/suivi/:id/etape', wrap((req, res) => {
    const id = idOf(req);
    const kind = String(req.body?.kind ?? '');
    const at = String(req.body?.at ?? '').trim();
    const note = String(req.body?.note ?? '').slice(0, 200);
    try {
      if (kind === 'relance') A.recordTracking(ctx, id, { kind, at: (at || new Date().toISOString()).slice(0, 10), note });
      else A.recordTracking(ctx, id, { kind, at, place: String(req.body?.place ?? '').slice(0, 200), note });
    } catch (e) {
      return back(res, safeBack(req.body?.back, '/candidatures?vue=liste'), e.message, true);
    }
    back(res, safeBack(req.body?.back, '/candidatures?vue=liste'), { appel: 'Appel noté.', entretien: 'Entretien enregistré : il est aussi dans votre calendrier.', relance: 'Relance notée : prochain rappel dans 7 jours.', refus: 'Refus noté : plus de relance pour cette candidature.' }[kind] ?? 'Enregistré.');
  }));
  app.get('/suivi.csv', (req, res) => {
    const header = ['Entreprise', 'Poste', 'Origine', 'Envoyée le', 'État', 'Prochaine étape', 'Date prochaine étape', 'Entretien', 'Lieu', 'Notes', 'Annonce'];
    const body = trackingRows().map((r) => [r.company, r.job_title, r.origin, r.applied_at ? r.applied_at.slice(0, 10) : '', r.state.label, r.state.next?.text ?? '', r.state.next?.date ?? '', r.interview_at ?? '', r.interview_place ?? '', (r.notes ?? '').replace(/\s+/g, ' ').trim(), r.url ?? '']);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="suivi-candidatures-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
    res.send(csvDocument(header, body));
  });
  app.get('/suivi/:id/agenda.ics', (req, res) => {
    const id = idOf(req);
    const type = AGENDA_TYPES[req.query.type] ? String(req.query.type) : req.query.type === 'tout' ? null : 'entretien';
    if (!A.getApplicationByJob(db, id)) return res.status(404).send('Candidature introuvable');
    const events = agendaEvents(db, { jobId: id, types: type ? [type] : null });
    if (!events.length) return res.status(400).send('Aucune date à exporter : renseignez d’abord l’entretien ou la relance.');
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${type ?? 'agenda'}-${id}.ics"`, 'Cache-Control': 'no-store' });
    res.send(agendaFile(events));
  });

  app.get('/suivi/nouvelle', (req, res) => send(res, V.externalTrackPage({ csrf, ...flash(req) })));
  app.post('/suivi/nouvelle', wrap((req, res) => {
    const b = req.body ?? {};
    const values = { company: String(b.company ?? '').trim(), title: String(b.title ?? '').trim(), sent: b.sent, canal: b.canal, url: b.url, relance: b.relance, description: b.description, notes: b.notes };
    if (!values.company || !values.title) return send(res.status(400), V.externalTrackPage({ csrf, msg: 'Entreprise et intitulé sont obligatoires.', err: true, values }));
    const canal = V.CANAUX.find(([k]) => k === b.canal)?.[1] ?? 'Autre';
    let offer;
    try {
      offer = buildManualOffer({ url: values.url || null, title: values.title, company: values.company, description: values.description || `${values.title} · ${values.company} (candidature envoyée hors de l'outil)` });
    } catch (e) {
      return send(res.status(400), V.externalTrackPage({ csrf, msg: e.message, err: true, values }));
    }
    offer = { ...offer, source: `externe:${b.canal && V.CANAUX.some(([k]) => k === b.canal) ? b.canal : 'autre'}`, company: values.company, title: values.title };
    const r = saveOffer(db, offer);
    const id = r.id;
    const app = db.prepare('SELECT status FROM applications WHERE job_id = ?').get(id);
    const at = /^\d{4}-\d{2}-\d{2}$/.test(String(values.sent ?? '')) ? `${values.sent}T12:00:00.000Z` : new Date().toISOString();
    const parts = [`envoyée hors de l'outil (${canal})`];
    if (values.relance) parts.push(`relance prévue le ${values.relance}`);
    if (values.notes) parts.push(values.notes.trim());
    try {
      A.recordExternalApplication(ctx, id, { at, note: parts.join(' · ') });
    } catch (e) {
      return back(res, `/offer/${id}`, `Cette offre est déjà suivie (${e.message}) : aucune candidature ajoutée.`, true);
    }
    ctx.logger.log({ source: 'suivi', offer: values.title, action: 'application.external', result: `#${id} ${canal}` });
    back(res, `/offer/${id}`, r.status === 'duplicate' ? 'Offre déjà connue : candidature enregistrée dessus.' : 'Candidature enregistrée.');
  }));

  // ── Documents : CV, modèles de lettre, association à chaque métier recherché ─────────────────────────────────────
  const listOf = (v) => (v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);
  const linkedinView = () => ({
    linkedin: (() => { const l = loadLinkedin(db); return l ? { at: String(l.imported_at).slice(0, 10), counts: l.counts, headline: l.profile?.headline ?? '', added: loadProfile(db)?.linkedin?.added ?? null } : null; })(),
    liWeb: { connected: linkedinWebConnected(ctx.config), info: linkedinWebInfo(ctx.config), job: liJob },
  });
  const documentsView = (req) => {
    const targets = (ctx.config.search.targets ?? []).map((t) => ({ id: t.id, label: t.label ?? t.id }));
    const models = Lib.listLetterModels(ctx.config.dataDir);
    const rows = Lib.resumeRows(ctx);
    const style = loadLetterStyle(ctx.config.dataDir);
    return {
      resumes: rows.map((r) => ({ id: r.id, label: r.label, orientation: r.a.orientation, layout: r.a.layout ?? '', skills: (r.a.skills ?? []).length, targets: r.a.targets ?? [], used: db.prepare('SELECT COUNT(*) c FROM applications WHERE cv_resume_id = ?').get(r.id).c })),
      targets: targets.map((t) => ({ ...t, cv: Lib.topResumeFor(ctx, t.id), model: Lib.modelForTarget(ctx.config.dataDir, t.id) })),
      models,
      defaultText: Lib.defaultModelText(ctx.config.dataDir, STARTER_TEMPLATE),
      defaultExists: fs.existsSync(letterFiles(ctx.config.dataDir).template),
      editId: String(req?.query?.edit ?? ''),
      defaultTemplate: style.hasTemplate || style.invalidTemplate ? { invalid: style.invalidTemplate, words: style.template.split(/\s+/).length } : null,
      info: loadLetterInfo(ctx.config.dataDir),
      infoFields: INFO_FIELDS,
      genders: GENDERS,
      suggestions: loadSuggestions(ctx.config.dataDir),
      editRules: editSuggestions(db, ctx.config.dataDir),
      avoidPhrases: style.avoidPhrases,
      aiReady: canUse(ctx.llm, 'letter'),
      aiNames: engineNames(ctx.llm, 'letter'),
    };
  };
  app.get('/documents', (req, res) => {
    allowAppJs(res);
    const onglet = req.query.onglet === 'lettres' || req.query.edit ? 'lettres' : 'cv';
    send(res, V.documentsPage({ ...documentsView(req), onglet, counts: profileCounts(db), csrf, ...flash(req) }).toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  });
  // règles apprises de vos corrections : appliquées seulement si vous les acceptez
  app.post('/documents/regles/decider', wrap((req, res) => {
    const r = decideEditRule(db, ctx.config.dataDir, String(req.body?.key ?? ''), req.body?.decision === 'accepter');
    back(res, '/documents?onglet=lettres#regles', r.applied ? (r.rule.type === 'avoid' ? `Règle ajoutée : ne plus écrire « ${r.rule.phrase} ».` : `Ajouté à vos informations : « ${r.rule.phrase} ».`) : 'Proposition ignorée : elle ne reviendra pas.');
  }));
  app.post('/documents/regles/retirer', wrap((req, res) => {
    removeAvoidPhrase(ctx.config.dataDir, String(req.body?.phrase ?? ''));
    back(res, '/documents?onglet=lettres#regles', 'Formule retirée de vos règles.');
  }));
  const file = (req) => req.files?.find((f) => f.name === 'file');
  // fiche d'un CV : ce qui est lu dans CE document, suggestions à valider, « À vérifier »
  app.get('/documents/cv/:id', (req, res) => {
    const r = Lib.resumeRows(ctx).find((x) => x.id === Number(req.params.id));
    if (!r) return res.status(404).send('CV introuvable');
    const profile = loadProfile(db);
    const targets = (ctx.config.search.targets ?? []).filter((t) => t.enabled !== false).map((t) => ({ id: t.id, label: t.label ?? t.id }));
    const text = db.prepare('SELECT text FROM resumes WHERE id = ?').get(r.id)?.text ?? '';
    const a = r.a;
    const sugg = suggestionsFor(ctx, { ...r, text }, profile);
    const skills = (a.skills ?? []).map((id) => ({ id, label: TAXONOMY.find((t) => t.id === id)?.label ?? id }));
    send(res, V.cvFichePage({ r, a, headline: effectiveHeadline(a), facts: cvFacts(profile, r.label), sugg, targets, assoc: a.targets ?? [], skills, refusedSkills: a.review?.skills_refused ?? [], robot: robotCard({ resume: { ...r, text }, report: atsReport({ resume: { ...r, text } }) }), csrf, ...flash(req) }));
  });
  app.post('/documents/cv/:id/revision', wrap((req, res) => {
    try {
      applyReview(ctx, Number(req.params.id), { action: String(req.body.action ?? ''), value: String(req.body.value ?? '') });
      back(res, `/documents/cv/${req.params.id}`, 'Décision enregistrée pour ce CV.');
    } catch (e) {
      back(res, `/documents/cv/${req.params.id}`, e.message, true);
    }
  }));
  app.post('/documents/cv/ajouter', wrap(async (req, res) => {
    const f = file(req);
    if (!f) return back(res, '/documents#cv', 'Choisissez un fichier PDF.', true);
    try {
      const r = await Lib.addResumeFile(ctx, f);
      back(res, '/documents#cv', `CV « ${r.label} » ajouté, profil refait${r.partial ? ' (CV lu en partie : vérifiez Mon profil)' : ''}${r.warnings.length ? nb` (${r.warnings.length} point(s) à vérifier dans Profil)` : ''}.${duplicatesNote(db)}`);
    } catch (e) {
      back(res, '/documents#cv', e.message, true);
    }
  }));
  app.post('/documents/profil/reconstruire', wrap(async (req, res) => {
    try {
      const r = await Lib.rebuildFromFiles(ctx);
      back(res, '/documents#cv', r ? `Profil refait à partir de ${r.resumes.length} CV.` : 'Aucun CV : ajoutez-en un.', !r);
    } catch (e) {
      back(res, '/documents#cv', e.message, true);
    }
  }));
  app.post('/documents/cv/:id/supprimer', wrap(async (req, res) => {
    if (req.body?.confirme !== 'on') return back(res, '/documents#cv', 'Cochez « effacer définitivement » pour supprimer ce CV.', true);
    try {
      const r = await Lib.removeResume(ctx, req.params.id);
      const orphan = r.orphaned ? nb` · ${r.orphaned} candidature(s) n'ont plus de CV : choisissez-en un dans leur fiche (« Modifier »)` : '';
      const dropped = r.dropped ? nb` · ${r.dropped} candidature(s) non envoyée(s) supprimée(s) : relancez une recherche` : '';
      back(res, '/documents#cv', `CV retiré${dropped}${r.reassigned ? nb` · ${r.reassigned} candidature(s) en attente ont été réattribuées au meilleur CV restant (à relire)` : ''}${r.deleted ? ' · fichier et données effacés définitivement (les candidatures envoyées gardent leur historique)' : ''}${orphan}. Si le profil ne correspond plus, cliquez sur « Refaire le profil ».`);
    } catch (e) {
      back(res, '/documents#cv', e.message, true);
    }
  }));
  // — LinkedIn par navigateur (comme Outlook Web) : VOUS vous connectez dans la fenêtre ; lecture seule de VOTRE profil
  let liJob = { state: 'idle', message: '' };
  const liOpts = () => ({ playwright: mailing.playwright, timeoutMs: mailing.webTimeoutMs });
  app.post('/documents/linkedin/connecter', wrap((req, res) => {
    if (req.body.confirm !== 'on') return back(res, '/profile#linkedin', 'Cochez la case pour confirmer : les conditions d’utilisation de LinkedIn restreignent les outils automatisés (c’est votre choix et votre responsabilité).', true);
    if (liJob.state === 'running') return back(res, '/profile#linkedin', 'Une opération LinkedIn est déjà en cours.', true);
    liJob = { state: 'running', message: 'Fenêtre de connexion ouverte : connectez-vous vous-même à LinkedIn (mot de passe, vérification éventuelle). Elle se fermera toute seule.' };
    (mailing.linkedinConnect ?? connectLinkedin)(ctx.config, liOpts())
      .then(() => { liJob = { state: 'done', message: 'LinkedIn connecté. Cliquez sur « Lire mon profil ».' }; ctx.logger?.log({ source: 'linkedin', action: 'web.connect', result: 'session LinkedIn connectée' }); })
      .catch((e) => { liJob = { state: 'error', message: e.message }; });
    back(res, '/profile#linkedin', liJob.message);
  }));
  app.post('/documents/linkedin/synchroniser', wrap((_req, res) => {
    if (liJob.state === 'running') return back(res, '/profile#linkedin', 'Une opération LinkedIn est déjà en cours.', true);
    liJob = { state: 'running', message: 'Lecture de votre profil LinkedIn en cours (quelques pages, avec des pauses)…' };
    (mailing.linkedinSync ?? syncLinkedinProfile)(ctx.config, { ...liOpts(), llm: ctx.llm })
      .then((data) => {
        saveLinkedin(db, data);
        const added = loadProfile(db)?.linkedin?.added;
        liJob = { state: 'done', message: nb`Profil LinkedIn lu : ${data.counts.experiences} poste(s), ${data.counts.education} formation(s), ${data.counts.skills} compétence(s)${added ? nb`, soit ${added.experiences} expérience(s) et ${added.education} formation(s) ajoutées à votre profil` : ''}.${data.note ? ` ${data.note}` : ''}${duplicatesNote(db)}` };
        ctx.logger?.log({ source: 'linkedin', action: 'web.sync', result: liJob.message });
      })
      .catch((e) => { liJob = { state: 'error', message: e.message }; ctx.logger?.log({ source: 'linkedin', action: 'web.sync', result: 'échec', error: e }); });
    back(res, '/profile#linkedin', liJob.message);
  }));
  app.post('/documents/linkedin/deconnecter', wrap((_req, res) => (forgetLinkedinWeb(ctx.config), (liJob = { state: 'idle', message: '' }), back(res, '/profile#linkedin', 'LinkedIn déconnecté : la session du navigateur est supprimée.'))));
  // — Profil LinkedIn : import de l'EXPORT OFFICIEL de vos données (aucune connexion au compte, aucun mot de passe)
  app.post('/documents/linkedin/importer', wrap((req, res) => {
    const f = file(req);
    if (!f) return back(res, '/profile#linkedin', 'Choisissez l’archive ZIP reçue de LinkedIn.', true);
    try {
      const d = importLinkedin(db, f.data, f.filename);
      const added = loadProfile(db)?.linkedin?.added;
      back(res, '/profile#linkedin', nb`LinkedIn importé : ${d.counts.experiences} poste(s), ${d.counts.education} formation(s), ${d.counts.skills} compétence(s)${added ? nb`, soit ${added.experiences} expérience(s) et ${added.education} formation(s) nouvelles ajoutées à votre profil` : ''}.${duplicatesNote(db)}`);
    } catch (e) {
      back(res, '/profile#linkedin', e.message, true);
    }
  }));
  app.post('/documents/linkedin/supprimer', wrap((_req, res) => (clearLinkedin(db), back(res, '/profile#linkedin', 'Import LinkedIn supprimé : le profil repose de nouveau sur vos CV seuls.'))));
  app.post('/documents/infos/suggestion/:n/:decision', wrap((req, res) => {
    try {
      const s = decideSuggestion(ctx.config.dataDir, Number(req.params.n), req.params.decision === 'accepter');
      back(res, '/documents?onglet=lettres#infos', req.params.decision === 'accepter' ? `Information enregistrée : ${s.field} = « ${s.value} ».` : 'Suggestion refusée.');
    } catch (e) {
      back(res, '/documents?onglet=lettres#infos', e.message, true);
    }
  }));
  app.post('/documents/infos', wrap((req, res) => {
    saveLetterInfo(ctx.config.dataDir, Object.fromEntries(INFO_FIELDS.map(([k]) => [k, req.body[k] ?? ''])));
    back(res, '/documents?onglet=lettres#infos', 'Informations enregistrées : elles servent pour la date et le contenu de vos lettres.');
  }));
  // un CV et une lettre par métier : un seul formulaire pour tous les métiers
  app.post('/documents/metiers', wrap((req, res) => {
    const b = req.body ?? {};
    const labels = new Set(Lib.resumeRows(ctx).map((r) => r.label));
    const targets = ctx.config.search.targets ?? [];
    if (targets.some((t) => b[`cv_${t.id}`] && !labels.has(String(b[`cv_${t.id}`])))) return back(res, '/documents#metiers', 'CV inconnu.', true);
    for (const t of targets) {
      if (b[`cv_${t.id}`] !== undefined) Lib.setTargetResume(ctx, t.id, String(b[`cv_${t.id}`]) || null);
      if (b[`model_${t.id}`] !== undefined) Lib.setTargetModel(ctx.config.dataDir, t.id, String(b[`model_${t.id}`]));
    }
    back(res, '/documents#metiers', 'CV et lettres enregistrés pour vos métiers.');
  }));
  const knownTargets = (v) => listOf(v).filter((id) => (ctx.config.search.targets ?? []).some((t) => t.id === id));
  app.post('/documents/modeles/ajouter', wrap(async (req, res) => {
    try {
      const f = file(req);
      const text = f ? await Lib.readModelUpload(f) : String(req.body.text ?? '');
      const label = String(req.body.label || (f ? f.filename.replace(/\.[^.]+$/, '') : '') || 'Modèle de lettre');
      const r = await ingestModel(ctx, { text, label, targets: knownTargets(req.body.t), source: f ? 'importé' : 'écrit' });
      const notes = [r.replaced.length ? nb`${r.replaced.length} élément(s) propre(s) à une offre remplacé(s) par des variables (${[...new Set(r.replaced.map((x) => `{{${x.variable}}}`))].join(', ')})` : '', r.autoTargets.length ? `associé automatiquement à : ${r.autoTargets.map((id) => (ctx.config.search.targets ?? []).find((t) => t.id === id)?.label ?? id).join(', ')}` : !r.model.targets.length ? 'utilisé pour toutes les offres sans modèle dédié' : ''].filter(Boolean);
      back(res, '/documents?onglet=lettres#lettres', `Modèle « ${r.model.label} » enregistré${notes.length ? `. ${notes.join(' ; ')}` : ''}${r.suggested ? nb` · ${r.suggested} information(s) proposée(s) dans « Lu dans vos modèles » (à accepter ou refuser)` : ''}. Relisez-le et adaptez-le si besoin.`);
    } catch (e) {
      back(res, '/documents?onglet=lettres#lettres', e.message, true);
    }
  }));
  app.post('/documents/modeles/generer', wrap(async (req, res) => {
    const target = (ctx.config.search.targets ?? []).find((t) => t.id === req.body.target);
    const profile = loadProfile(db);
    if (!target) return back(res, '/documents?onglet=lettres#lettres', 'Choisissez un métier.', true);
    if (!profile) return back(res, '/documents?onglet=lettres#lettres', 'Aucun profil : ajoutez d’abord un CV.', true);
    const top = Lib.topResumeFor(ctx, target.id);
    const resumeText = top ? db.prepare('SELECT text FROM resumes WHERE label = ? LIMIT 1').get(top.label)?.text ?? '' : '';
    const info = loadLetterInfo(ctx.config.dataDir);
    if (!info.city && !info.availability) return back(res, '/documents?onglet=lettres#infos', 'Avant de générer un modèle, renseignez au moins votre ville et votre disponibilité (« Pour toutes mes lettres »).', true);
    const r = await generateLetterModel({ profile, llm: ctx.llm, target, resumeText, notes: infoNotes(info), avoid: info.avoid });
    const m = Lib.saveLetterModel(ctx.config.dataDir, { label: `${target.label} (${r.by === 'ia' ? 'généré par l’IA' : 'modèle de départ'})`, targets: [target.id], text: r.text, source: r.by === 'ia' ? 'IA' : 'écrit' });
    Lib.setTargetModel(ctx.config.dataDir, target.id, m.id);
    back(res, '/documents?onglet=lettres#lettres', r.by === 'ia' ? `Modèle généré pour « ${target.label} » : relisez-le avant usage.` : r.note || 'Modèle de départ créé : à compléter.');
  }));
  app.post('/documents/modeles/:id/enregistrer', wrap((req, res) => {
    try {
      const m = Lib.listLetterModels(ctx.config.dataDir).find((x) => x.id === req.params.id);
      if (!m) return back(res, '/documents?onglet=lettres#lettres', 'Modèle introuvable.', true);
      Lib.saveLetterModel(ctx.config.dataDir, { id: m.id, label: req.body.label, targets: knownTargets(req.body.t), text: req.body.text });
      back(res, '/documents?onglet=lettres#lettres', 'Modèle enregistré.');
    } catch (e) {
      back(res, '/documents?onglet=lettres#lettres', e.message, true);
    }
  }));
  app.post('/documents/modeles/:id/supprimer', wrap((req, res) => (Lib.deleteLetterModel(ctx.config.dataDir, req.params.id), back(res, '/documents?onglet=lettres#lettres', 'Modèle supprimé.'))));
  // téléchargement d'un modèle (texte ou Word modifiable) — le modèle par défaut est « defaut »
  const modelDownload = (req, res) => {
    const id = req.params.id;
    const m = id === 'defaut' ? { label: 'modele-par-defaut', text: Lib.defaultModelText(ctx.config.dataDir, STARTER_TEMPLATE) } : Lib.listLetterModels(ctx.config.dataDir).find((x) => x.id === id);
    if (!m?.text) return res.status(404).send('Modèle introuvable');
    const base = String(m.label).replace(/[^\w.\- À-ÿ]/g, '_').slice(0, 60) || 'modele';
    if (req.params.ext === 'docx') return res.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').set('Content-Disposition', `attachment; filename="${base}.docx"`).send(buildDocx(m.text.split(/\n{2,}/).map((p) => ({ text: p.trim() })).filter((b) => b.text)));
    res.type('text/plain; charset=utf-8').set('Content-Disposition', `attachment; filename="${base}.txt"`).send(m.text);
  };
  app.get('/documents/modeles/:id.docx', (req, res) => ((req.params.ext = 'docx'), modelDownload(req, res)));
  app.get('/documents/modeles/:id.txt', (req, res) => ((req.params.ext = 'txt'), modelDownload(req, res)));
  app.post('/documents/defaut/enregistrer', wrap((req, res) => {
    try {
      saveTemplate(ctx.config.dataDir, String(req.body.text ?? ''));
      back(res, '/documents?onglet=lettres#lettres', 'Modèle par défaut enregistré.');
    } catch (e) {
      back(res, '/documents?onglet=lettres#lettres', e.message, true);
    }
  }));
  app.post('/documents/defaut/supprimer', wrap((req, res) => (fs.rmSync(letterFiles(ctx.config.dataDir).template, { force: true }), back(res, '/documents?onglet=lettres#lettres', 'Modèle par défaut supprimé.'))));

  app.get('/profile', (req, res) => {
    const profile = loadProfile(db);
    allowAppJs(res);
    send(res, V.profilePage({ ...linkedinView(), profile, counts: profileCounts(db), info: loadLetterInfo(ctx.config.dataDir), exportCount: exportableJobIds(db).length, manual: loadManual(db), csrf, ...flash(req) }).toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  });
  // Saisie manuelle du profil : ce que vous écrivez ici n'est jamais écrit dans les CV d'origine
  app.post('/profile/identite', wrap((req, res) => {
    setIdentity(db, req.body);
    setHeadline(db, req.body.headline ?? '');
    back(res, '/profile#coordonnees', 'Coordonnées enregistrées.');
  }));
  const PLACE = { experience: 'profil', education: 'formations', skill: 'competences' };
  app.post('/profile/ajouter/:kind', wrap((req, res) => {
    const ok = addItem(db, req.params.kind, req.body);
    if (req.body?.retour === 'analyse') return back(res, '/analytics#competences', ok ? `« ${String(req.body.label ?? '').slice(0, 80)} » est ajoutée à votre profil. Pour la citer dans une lettre, racontez un exemple dans Mes réalisations.` : 'Compétence non reconnue.', !ok);
    back(res, `/profile#${PLACE[req.params.kind] ?? 'profil'}`, ok ? 'Ajouté à votre profil.' : 'Renseignez les champs obligatoires (poste et employeur ; diplôme ; compétence).', !ok);
  }));
  app.post('/profile/supprimer/:kind/:index', wrap((req, res) => {
    const ok = removeItem(db, req.params.kind, Number(req.params.index));
    back(res, `/profile#${PLACE[req.params.kind] ?? 'profil'}`, ok ? 'Élément supprimé.' : 'Élément introuvable.', !ok);
  }));
  // Masquer / rétablir un élément issu du CV (LinkedIn se supprime dans LinkedIn, puis réimport)
  const KIND = { experience: 'experiences', education: 'education', skill: 'skills' };
  app.post('/profile/masquer/:kind', wrap((req, res) => {
    const kind = KIND[req.params.kind];
    const ok = kind && hideItem(db, kind, String(req.body.item ?? ''), String(req.body.label ?? ''));
    back(res, `/profile#${PLACE[req.params.kind] ?? 'profil'}`, ok ? 'Élément masqué : il n’apparaît plus dans votre profil ni dans vos lettres.' : 'Élément introuvable.', !ok);
  }));
  app.post('/profile/retablir/:kind', wrap((req, res) => {
    const kind = KIND[req.params.kind];
    unhideItem(db, kind, String(req.body.item ?? ''));
    back(res, `/profile#${PLACE[req.params.kind] ?? 'profil'}`, 'Élément rétabli.');
  }));
  // Sauvegarde : export de vos données (avant une réinitialisation) et restauration
  app.get('/profile/sauvegarde.zip', wrap((_req, res) => {
    const d = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="candidature-sauvegarde-${d}.zip"`);
    res.set('Content-Type', 'application/zip');
    res.end(exportBackup(db, ctx.config));
  }));
  app.post('/profil/restaurer', wrap((req, res) => {
    const f = req.files?.find((x) => x.name === 'file');
    if (!f) return back(res, '/profile#donnees', 'Choisissez le fichier de sauvegarde (.zip).', true);
    try {
      const c = importBackup(db, ctx.config, f.data);
      back(res, '/profile#donnees', nb`Sauvegarde restaurée : ${c.applications} candidature(s), ${c.offers} offre(s), ${c.cv} CV, ${c.letters} lettre(s), ${c.models} modèle(s) de lettre. Rien d'existant n'a été écrasé.`);
    } catch (e) {
      back(res, '/profile#donnees', e.message, true);
    }
  }));
  // Effacement volontaire de toutes les données personnelles (confirmation obligatoire)
  app.post('/profil/effacer', wrap((req, res) => {
    if (req.body?.confirm !== 'on') return back(res, '/reglages/effacer', 'Cochez la case pour confirmer l’effacement de toutes vos données.', true);
    const r = eraseAllPersonalData(db, ctx.config);
    const n = Object.values(r.rows).reduce((x, y) => x + y, 0);
    ctx.logger?.log({ source: 'web', action: 'data.erase', result: nb`${n} enregistrement(s), ${r.files.length} élément(s) de fichiers` });
    back(res, '/profile', nb`Données effacées : ${n} enregistrement(s) et ${r.files.length} élément(s) de fichiers. Vos réglages sont conservés. Ajoutez un CV pour recommencer.`);
  }));
  // Mes données et mes exports : toutes les candidatures dans une archive ZIP (lecture seule)
  app.get('/profile/export-candidatures.zip', wrap(async (_req, res) => {
    const r = await exportAllApplications(ctx);
    res.type('application/zip').set('Content-Disposition', `attachment; filename="${r.filename}"`).send(r.buffer);
  }));
  app.get('/resume/:id.pdf', (req, res) => {
    const r = db.prepare('SELECT * FROM resumes WHERE id = ?').get(Number(req.params.id));
    if (!r || !fs.existsSync(r.path)) return res.status(404).send('CV introuvable');
    res.type('application/pdf').set('Content-Disposition', `${req.query.telecharger ? 'attachment' : 'inline'}; filename="${r.filename.replace(/[^\w.-]/g, '_')}"`).send(fs.readFileSync(r.path));
  });
  // un CV n'a qu'une page ; un CV retiré garde seulement son fichier, s'il existe encore
  app.get('/resume/:id', (req, res) => {
    const id = Number(req.params.id);
    if (Lib.resumeRows(ctx).some((x) => x.id === id)) return redirectLocal(res, `/documents/cv/${id}`);
    const r = db.prepare('SELECT path FROM resumes WHERE id = ?').get(id);
    if (!r) return res.status(404).send('CV introuvable');
    if (fs.existsSync(r.path)) return redirectLocal(res, `/resume/${id}.pdf`);
    back(res, '/documents#cv', 'Ce CV a été retiré : son fichier n’existe plus.', true);
  });
  app.get('/logs', (_req, res) => send(res, V.logsPage({ rows: db.prepare('SELECT * FROM action_log ORDER BY id DESC LIMIT 200').all() })));

  app.use((err, _req, res, _next) => {
    ctx.logger?.log({ source: 'web', action: 'http.error', result: 'erreur', error: err });
    res.status(500).send('Erreur interne : voir le journal.');
  });
  return app;
}

export function startServer(ctx, opts = {}) {
  const csrfToken = crypto.randomBytes(24).toString('hex');
  ctx.phone = createPhoneAccess(ctx, opts.phone);
  const app = createApp(ctx, { csrfToken, ...opts });
  ctx.phone.attach(app);
  const first = opts.port ?? ctx.config.port;
  // port déjà pris (ex. une autre fenêtre de « candidature » reste ouverte) : essai des ports suivants, sauf si un port précis est imposé (port 0 = libre)
  const candidates = opts.port === undefined && first ? Array.from({ length: 20 }, (_, i) => first + i) : [first];
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryPort = (i) => {
      const server = app.listen(candidates[i], '127.0.0.1');
      server.once('error', (e) => {
        // redémarrage : l'ancien processus libère le port dans un instant, on le réessaie (au lieu de prendre le port suivant)
        if (e.code === 'EADDRINUSE' && opts.waitForPort && Date.now() - t0 < opts.waitForPort) return setTimeout(() => tryPort(i), 100);
        if (e.code === 'EADDRINUSE' && i + 1 < candidates.length) return tryPort(i + 1);
        reject(new Error(e.code === 'EADDRINUSE' ? `Le port ${candidates[i]} est déjà utilisé : fermez l'autre fenêtre de « candidature » ou choisissez un autre PORT dans .env.` : `Impossible de démarrer l'interface web : ${e.message}`));
      });
      server.once('listening', () => {
        const { phone } = ctx;
        server.once('close', () => { phone.stop(); });
        phone.start().catch(() => {}); // seulement si vous l'avez activé
        resolve({ server, csrfToken, url: `http://127.0.0.1:${server.address().port}`, port: server.address().port });
        // lettres déjà enregistrées avec du texte illisible : régénérées en arrière-plan
        if (opts.hooks?.prepareDocuments) repairGarbledLetters(ctx, { generate: opts.hooks.prepareDocuments }).catch(() => {});
      });
    };
    tryPort(0);
  });
}
