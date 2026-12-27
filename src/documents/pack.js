import fs from 'node:fs';
import { stampFr } from '../util/date.js';
import path from 'node:path';
import { getFull } from '../applications.js';
import { loadProfile } from '../profile/build.js';
import { buildBrief } from '../brief.js';
import { renderCvPdf, renderLetterPdf } from './render.js';
import { senderCity, genderOf } from './letter-info.js';
import { loadInterviewPrep, renderInterviewMarkdown } from '../interview.js';
import { sha256 } from '../util/text.js';
import { safeJson } from '../db/jobs.js';
import { now } from '../db/index.js';

export const slug = (s, max = 48) => String(s ?? 'x').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'x';
const fence = (t, max = 4000) => '```\n' + String(t ?? '').slice(0, max).replace(/```/g, "'''") + '\n```';
const dateOnly = (d) => String(d).slice(0, 10);

/** Source de vérité du pack : instantané « envoyé », sinon « validé », sinon brouillon courant (signalé comme tel). */
function pickVersion(db, full) {
  const snap = (kind) => db.prepare('SELECT * FROM application_snapshots WHERE application_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(full.app.id, kind);
  const sent = snap('sent');
  if (sent) return { ...sent, kind: 'envoyé' };
  const appr = snap('approved');
  if (appr) return { ...appr, kind: 'validé (non envoyé)' };
  const a = full.app;
  const r = a.cv_resume_id ? db.prepare('SELECT label, sha256 FROM resumes WHERE id = ?').get(a.cv_resume_id) : null;
  return { kind: 'brouillon (NON validé)', at: now(), cv_resume_id: a.cv_resume_id, cv_label: r?.label ?? a.cv_used, cv_sha256: r?.sha256 ?? null, cv_variant: a.cv_variant, cv_arrangement: null, cover_letter: a.cover_letter, email_subject: a.email_subject, email_body: a.email_body, letter_mode: a.letter_mode, recipient: full.offer.contact_email ?? null };
}

/**
 * Application Pack : dossier complet et autonome d'une candidature, généré depuis la base.
 *   <packDir>/<entreprise>/<date>_offre-<id>/ { offre.md, analyse.md, CV.pdf, lettre.pdf|lettre.txt, email.txt, entretien.md, notes.md, historique.md, manifeste.json }
 * Il contient la version EXACTE du CV et de la lettre qui ont été validées / envoyées (instantanés), jamais une version régénérée.
 */
export async function exportPack(ctx, jobId, { baseDir = ctx.config.packDir, today = new Date() } = {}) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  const profile = loadProfile(db);
  if (!full || !profile) throw new Error('Offre ou profil introuvable');
  const { offer, app } = full;
  const ver = pickVersion(db, full);
  const day = dateOnly(app.applied_at ?? today.toISOString());
  const root = path.resolve(baseDir);
  const dir = path.resolve(root, slug(offer.company), `${day}_offre-${offer.id}`);
  if (!dir.startsWith(root + path.sep)) throw new Error('Chemin de pack invalide');
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const write = (name, data) => (fs.writeFileSync(path.join(dir, name), data), files.push(name));
  const warnings = [];
  const brief = buildBrief(ctx, jobId);
  const raw = safeJson(db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(jobId).raw, {});

  write('offre.md', `# ${offer.title} — ${offer.company}

- **URL de l'offre** : ${offer.url ?? '—'}
- **Lien de candidature** : ${offer.apply_url ?? '—'} · **E-mail publié** : ${offer.contact_email ?? '—'}
- **Source** : ${offer.source}${offer.source === 'francetravail' ? ` (France Travail${raw.dateActualisation ? `, mise à jour le ${String(raw.dateActualisation).slice(0, 10)}` : ''})` : ''}
- **Lieu** : ${offer.location ?? '—'} · **Contrat** : ${offer.contract_type ?? '—'} · **Salaire** : ${offer.salary ?? 'non communiqué'}
- **Expérience** : ${offer.experience ?? '—'} · **Télétravail** : ${offer.remote ?? '—'}
- **Publiée le** : ${offer.published_at ? dateOnly(offer.published_at) : '—'} · **Trouvée le** : ${dateOnly(offer.discovered_at)} · **Pack exporté le** : ${dateOnly(today.toISOString())}

## Description
${offer.description || '—'}
`);

  const bd = full.breakdown ?? {};
  write('analyse.md', `# Analyse — ${offer.title} — ${offer.company}

**Match : ${app.match_score ?? '—'}/100** · **Priorité : ${brief.priority.score}/100** · Canal : ${brief.priority.channel.label} · ~${brief.priority.minutes} min

## Détail du match
${Object.values(bd).map((v) => `- ${v.label} (${Math.round(v.weight * 100)} %) : ${v.score} — ${v.note}`).join('\n') || '—'}

## Pourquoi cette offre est intéressante
${brief.reasons.map((x) => `- ${x}`).join('\n') || '—'}

## À mettre en avant (sources : CV)
${brief.highlights.map((h) => `- ${h.text} _(${h.proof.join(', ') || 'CV'})_`).join('\n') || '—'}

## Ce que le recruteur recherche
${brief.recruiterWants.map((w) => `- ${{ ok: '✓', partial: '≈', missing: '✗' }[w.status]} ${w.text}`).join('\n')}

## Points de vigilance
${brief.vigilance.map((x) => `- ${x}`).join('\n') || '—'}

## CV et lettre
- CV recommandé : ${brief.cv.label ?? '—'} (${brief.cv.reason ?? '—'})
- Lettre : ${brief.letter.label} (${brief.letter.reason})
`);

  // — CV : version exacte
  const cvLabel = ver.cv_label ?? 'cv';
  if (ver.cv_variant === 'adapted' && ver.cv_arrangement) {
    write('CV.pdf', await renderCvPdf(JSON.parse(ver.cv_arrangement)));
  } else {
    const res = ver.cv_resume_id ? db.prepare('SELECT path, sha256 FROM resumes WHERE id = ?').get(ver.cv_resume_id) : null;
    if (res && fs.existsSync(res.path)) {
      const bytes = fs.readFileSync(res.path);
      if (ver.cv_sha256 && sha256(bytes) !== ver.cv_sha256) warnings.push(`Le fichier du CV « ${cvLabel} » a changé depuis la validation : la copie jointe n'est PAS la version envoyée.`);
      write('CV.pdf', bytes);
    } else warnings.push(`Fichier du CV « ${cvLabel} » introuvable : version non archivée (empreinte conservée dans le manifeste).`);
  }

  // — lettre et e-mail : textes réellement validés / envoyés
  if (ver.cover_letter?.trim()) {
    write('lettre.txt', ver.cover_letter);
    write('lettre.pdf', await renderLetterPdf({ text: ver.cover_letter, profile, offer, date: new Date(ver.at), city: senderCity(ctx, profile), gender: genderOf(ctx) }));
  } else write('lettre.txt', `Aucune lettre (mode : ${ver.letter_mode ?? 'recommandé'}).\n`);
  write('email.txt', `Version : ${ver.kind} (${ver.at})\nÀ : ${ver.recipient ?? '—'}\nObjet : ${ver.email_subject ?? '—'}\n\n${ver.email_body ?? ''}\n`);

  const prep = loadInterviewPrep(db, jobId);
  write('entretien.md', prep ? renderInterviewMarkdown(prep) : "# Entretien\n\nPas encore préparé (disponible depuis l'interface lorsque le statut est « Entretien »).\n");

  const events = db.prepare('SELECT * FROM email_events WHERE application_id = ? ORDER BY COALESCE(received_at, processed_at)').all(app.id);
  const insight = db.prepare('SELECT * FROM refusal_insights WHERE application_id = ?').get(app.id);
  write('notes.md', `# Notes — ${offer.title} — ${offer.company}\n\nStatut : ${app.status} · candidature : ${app.applied_at ?? '—'} · première réponse : ${app.response_at ?? '—'}\n\n## Notes\n${app.notes || '—'}\n\n## Échanges\n${events.map((e) => `- ${stampFr(e.received_at ?? e.processed_at)} · ${e.direction} · ${e.category ?? ''} · ${e.subject ?? ''}`).join('\n') || '—'}\n${insight ? `\n## Enseignements du refus\n- Raison : ${insight.reason ?? '—'}\n- Compétences citées : ${safeJson(insight.skills, []).join(', ') || '—'}\n- Niveau : ${insight.experience_level ?? '—'} · Profil retenu : ${insight.profile_type ?? '—'}\n` : ''}`);

  const revs = db.prepare('SELECT * FROM application_revisions WHERE application_id = ? ORDER BY id').all(app.id);
  const snaps = db.prepare('SELECT id, kind, at, cv_label, cv_variant, cv_sha256 FROM application_snapshots WHERE application_id = ? ORDER BY id').all(app.id);
  write('historique.md', `# Historique des modifications\n\n## Instantanés (validé / envoyé)\n${snaps.map((s) => `- ${stampFr(s.at)} · **${s.kind}** · CV ${s.cv_label} (${s.cv_variant}) · sha256 ${String(s.cv_sha256).slice(0, 12)}…`).join('\n') || '—'}\n\n## Modifications\n${revs.map((r) => `### ${stampFr(r.at)} · ${r.actor} · ${r.field}\n**Avant**\n${fence(r.old_value)}\n**Après**\n${fence(r.new_value)}`).join('\n\n') || '—'}\n`);

  const manifest = { jobId, exportedAt: now(), version: ver.kind, snapshotAt: ver.at, status: app.status, url: offer.url, company: offer.company, title: offer.title, cv: { label: cvLabel, variant: ver.cv_variant, sha256: ver.cv_sha256 }, letterMode: ver.letter_mode, recipient: ver.recipient, warnings, files: [...files, 'manifeste.json'] };
  write('manifeste.json', JSON.stringify(manifest, null, 2));
  ctx.logger?.log({ source: 'pack', offer: offer.title, action: 'pack.export', result: `${dir} (${ver.kind})${warnings.length ? ' — ' + warnings.length + ' avertissement(s)' : ''}` });
  return { dir, files: manifest.files, version: ver.kind, warnings };
}
