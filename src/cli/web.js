import { boot, run } from './_boot.js';
import { startServer } from '../web/server.js';
import { ensureProfile } from '../documents/library.js';
import { loadProfile } from '../profile/build.js';
import { scorePending } from '../matching/index.js';
import { defaultHooks } from '../hooks.js';
import { openTarget } from '../util/open.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMailWatch } from '../mail/watch.js';
import { startHealthWatch } from '../health.js';
import { startSearchSchedule } from '../search-schedule.js';
import { onboardingState } from '../onboarding.js';
import { startUpdateWatch } from '../launcher/web-update.js';
import { createLlm } from '../llm/client.js';
import { configureDetectCache } from '../llm/detect-async.js';
import path from 'node:path';
import { setJobspyAsyncDetection } from '../sources/jobspy.js';

run(async () => {
  const ctx = boot();
  // vérification du démarrage (utilisée après une mise à jour, avant de remplacer le serveur en cours) : tout est chargé, la base est ouverte
  if (process.argv.includes('--selfcheck')) {
    ctx.db.prepare('SELECT 1').get();
    console.log('SELFCHECK OK');
    process.exit(0);
  }
  // serveur web : jamais de détection bloquante des programmes (IA, Python) ; calculée en arrière-plan dès maintenant
  ctx.asyncDetect = true;
  setJobspyAsyncDetection(true);
  configureDetectCache(path.join(ctx.config.dataDir, '.detect-cache.json')); // détection : au plus une fois par jour, mémorisée sur disque
  ctx.llm = createLlm(ctx.config, { asyncDetect: true });
  for (const e of Object.values(ctx.llm.engines)) void e.detection;
  // redémarrage demandé depuis la page « Mise à jour » : un nouveau processus prend le relais après un court délai (le port doit se libérer)
  const wait = Number(process.env.CANDIDATURE_START_DELAY_MS) || 0;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  let handle = null;
  const restart = () => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--no-open'], { detached: true, stdio: 'ignore', env: { ...process.env, CANDIDATURE_RESTART: '1' } });
    child.unref();
    setTimeout(() => { handle?.server.close(); process.exit(0); }, 150);
  };
  handle = await startServer(ctx, { hooks: defaultHooks(), restart, waitForPort: process.env.CANDIDATURE_RESTART ? 8000 : 0 });
  const { url } = handle;
  // CV ajouté mais profil jamais construit (lecture qui avait échoué) : rattrapé ici, sans rien demander
  if (!loadProfile(ctx.db)) {
    ensureProfile(ctx)
      .then((p) => (p ? scorePending(ctx, { useAi: false }) : null))
      .catch((e) => console.log(`CV non lu : ${e.message}`));
  }
  // relève la messagerie en arrière-plan (lecture seule) tant que l'interface tourne
  startMailWatch(ctx);
  ctx.updateWatch = startUpdateWatch(ctx); // mise à jour disponible ? au plus une fois par jour, en arrière-plan (processus séparé)
  ctx.healthWatch = startHealthWatch(ctx, { busy: () => ctx.searchBusy?.() }); // selon le réglage du Diagnostic : jamais (défaut), une fois par jour ou à chaque démarrage
  ctx.searchSchedule = startSearchSchedule(ctx, { run: () => ctx.runSearchJob?.(), busy: () => ctx.searchBusy?.() }); // recherche quotidienne : rattrapage si l'heure est passée
  console.log(`\nInterface disponible sur ${url}  ${ctx.phone.settings().enabled ? '(accès téléphone activé : Réglages, Téléphone)' : '(accessible uniquement depuis cette machine)'}\nCtrl+C pour arrêter.`);
  // ouvre le navigateur si on est dans un terminal (désactivable : --no-open)
  if (process.stdout.isTTY && !process.argv.includes('--no-open')) openTarget(onboardingState(ctx).first ? `${url}/demarrage` : url); // premier lancement : assistant de démarrage
});
