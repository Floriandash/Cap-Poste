import { nb } from '../util/accord.js';
import { boot, run } from './_boot.js';
import { runSearchPipeline } from '../pipeline.js';

run(async () => {
  const ctx = boot();
  console.log(`IA : ${ctx.llm.available ? `claude-code (${ctx.llm.model})` : `local, sans IA (${ctx.llm.reason})`} · e-mails : ${ctx.mailer.kind === 'browser' ? 'Outlook Web (lecture), envoi simulé' : ctx.mailer.kind === 'imap' ? 'messagerie IMAP (lecture), envoi simulé' : 'simulation (data/outbox)'}\n`);
  const r = await runSearchPipeline(ctx);
  const c = r.collected;
  console.log(nb`\nRecherche : ${c.found} offres lues · ${c.inserted.length} nouvelles · ${c.duplicates} doublons · ${c.rejected} écartées · ${c.errors} erreur(s) de source`);
  console.log(`Scoring : ${r.scored} offres évaluées · brouillons CV + lettre préparés : ${r.prepared} · notifications : ${r.notified.sent}/${r.notified.candidates}`);
  console.log('Les offres sont dans le tableau de bord. Aucune candidature n’a été envoyée.');
});
