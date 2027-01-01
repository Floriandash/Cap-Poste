import fs from 'node:fs';
import path from 'node:path';
import { loadProfile } from './profile/build.js';
import { ACTIVE_RESUME_SQL } from './db/jobs.js';
import { canUse } from './llm/util.js';
import { mailSources } from './mail/tracking.js';

/**
 * ASSISTANT DE DÉMARRAGE (web) : liste des étapes avec leur état réel, chacune renvoyant vers la page du tableau de bord qui la traite.
 * Même marqueur que l'assistant du terminal (data/.onboarding.json) : terminé d'un côté, terminé de l'autre. Rien n'est obligatoire.
 */
export const markerFile = (config) => path.join(config.dataDir, '.onboarding.json');
export const onboardingDone = (config) => fs.existsSync(markerFile(config));

export function onboardingState(ctx) {
  const { db, config } = ctx;
  const cvCount = db.prepare(`SELECT COUNT(*) n FROM resumes WHERE ${ACTIVE_RESUME_SQL}`).get().n;
  const profile = loadProfile(db);
  let mail = false;
  try { mail = mailSources(ctx).any; } catch { /* aucune messagerie */ }
  const ai = ['profile', 'score', 'draft'].some((t) => canUse(ctx.llm, t));
  const partial = String(profile?.meta?.built_by ?? '').startsWith('parser-partiel');
  const steps = [
    { id: 'ai', title: 'Connecter une intelligence artificielle', done: ai, recommended: true, detail: ai ? 'connectée' : 'fortement recommandé : elle lit votre CV en entier, même en colonnes. Claude, ChatGPT, Gemini, modèle local ou clé', href: '/ia#gerer', required: false },
    { id: 'cv', title: 'Ajouter votre CV', done: cvCount > 0, detail: cvCount ? `${cvCount} CV enregistré${cvCount > 1 ? 's' : ''}` : 'PDF uniquement ; l’original n’est jamais modifié', href: '/documents#cv', required: true },
    { id: 'profile', title: 'Construire votre profil', done: Boolean(profile), detail: partial ? (ai ? 'CV lu en partie : « Refaire le profil » le relit avec votre IA' : 'CV lu en partie : connectez une IA, ou complétez « Mon profil »') : profile ? `Profil de ${profile.identity?.full_name ?? 'candidat'}` : 'après l’ajout du CV : « Refaire le profil »', href: '/documents', required: true },
    { id: 'search', title: 'Choisir vos métiers et votre zone', done: (config.search.targets ?? []).some((t) => t.enabled !== false) && Boolean(config.search.location?.home), detail: `${(config.search.targets ?? []).filter((t) => t.enabled !== false).map((t) => t.label ?? t.id).join(' · ') || 'aucun métier'}, ${config.search.location?.home ?? 'zone non définie'}`, href: '/settings', required: true },
    { id: 'notify', title: 'Votre adresse e-mail, pour les notifications', done: Boolean(config.candidate?.notifyEmail || config.candidate?.email), detail: config.candidate?.notifyEmail || config.candidate?.email || 'facultatif', href: '/configuration', required: false },
    { id: 'sources', title: 'Sites d’emploi (France Travail, service public…)', done: Boolean(config.ft?.clientId) || Boolean(config.search.sources?.servicepublic?.enabled) || Boolean(config.search.sources?.emploiterritorial?.enabled), detail: 'facultatif', href: '/agregateurs', required: false },
    { id: 'mail', title: 'E-mail (repérer les réponses des recruteurs)', done: mail, detail: 'facultatif, lecture seule', href: '/comptes', required: false },
  ];
  return { steps, done: onboardingDone(config), ready: steps.filter((s) => s.required).every((s) => s.done), first: !onboardingDone(config) && !profile };
}

export function finishOnboarding(ctx) {
  const st = onboardingState(ctx);
  fs.mkdirSync(ctx.config.dataDir, { recursive: true });
  fs.writeFileSync(markerFile(ctx.config), JSON.stringify({ completedAt: new Date().toISOString(), via: 'web', skipped: st.steps.filter((s) => !s.done).map((s) => s.id) }, null, 2));
  return st;
}
