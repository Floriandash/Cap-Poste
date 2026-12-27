import { nb } from '../util/accord.js';
import { requiredSkills, hasSalary } from './heuristics.js';
import { skillById } from '../profile/taxonomy.js';
import { norm } from '../util/text.js';

const period = (e) => (e.start ? `${e.start}${e.end && e.end !== e.start ? '–' + e.end : ''}` : '');

/** Explications factuelles (mode sans IA) : chaque phrase s'appuie sur un fait du profil ou de l'offre. */
export function explain({ offer, profile, parts }) {
  const why = [];
  const vig = [];
  const first = profile.identity.first_name ?? 'le candidat';

  why.push(`Intitulé : « ${offer.title} » — ${parts.metier.note}.`);
  if (parts.competences.matched.length) why.push(`Compétences demandées que vous avez (vérifiées dans vos CV) : ${parts.competences.matched.slice(0, 8).join(', ')}.`);

  const req = new Set(requiredSkills(offer));
  const ranked = profile.experiences
    .map((e) => ({ e, hits: (e.skills ?? []).filter((id) => req.has(id)) }))
    .filter((x) => x.hits.length)
    .sort((a, b) => b.hits.length - a.hits.length)
    .slice(0, 2);
  for (const { e, hits } of ranked) why.push(`${e.title} — ${e.employer} (${period(e)}) : couvre ${hits.slice(0, 4).map((id) => skillById(id).label).join(', ')}.`);

  why.push(`Localisation : ${parts.localisation.note}.`);
  if (parts.contrat.score >= 100) why.push(`Contrat : ${parts.contrat.note}, dans vos critères.`);
  if (parts.autres.tags?.length) why.push(`Contexte : ${parts.autres.tags.join(', ')} (en phase avec votre projet : grand groupe / RSE / institutions).`);

  if (parts.competences.missing.length) vig.push(`Compétences demandées non retrouvées dans vos CV : ${parts.competences.missing.slice(0, 6).join(', ')}.`);
  for (const p of parts.competences.partial.filter((x) => /absent du CV/.test(x))) vig.push(`${p} — ajoutez-le à votre CV si c'est exact avant de postuler.`);
  if (parts.experience.required != null && parts.experience.required > parts.experience.have) vig.push(nb`Expérience : ${parts.experience.required} an(s) demandé(s), vous en avez ≈${parts.experience.have} ${parts.experience.scope && parts.experience.scope !== 'total' ? parts.experience.scope : 'dans vos CV'}.`);
  if (parts.experience.required == null) vig.push("Niveau d'expérience non précisé dans l'annonce.");
  if (parts.seniorite.score < 70) vig.push(`Séniorité : ${parts.seniorite.note}.`);
  if (parts.localisation.score < 65) vig.push(`Localisation moins pratique : ${parts.localisation.note}.`);
  if (!hasSalary(offer)) vig.push('Salaire non communiqué.');
  if (!offer.company || /non communiqu/i.test(offer.company)) vig.push("Entreprise non communiquée dans l'annonce.");
  const t = norm(`${offer.title} ${offer.description ?? ''}`);
  if (/anglais (courant|bilingue|professionnel)|bilingue|fluent english|english fluent|c1|c2/.test(t)) vig.push(`Anglais demandé à un niveau élevé ; vos CV indiquent ${profile.languages.find((l) => /anglais/i.test(l.name))?.level ?? 'un niveau non précisé'}.`);
  if (/permis b|vehicule|deplacements? (frequents|reguliers|nationaux)/.test(t)) vig.push('Mobilité / permis mentionnés dans l’annonce.');
  if (offer.contract_type === 'CDD' || offer.contractType === 'CDD') vig.push('CDD : vérifiez la durée et la possibilité de renouvellement / CDI.');
  if (offer.rawMeta?.incomplete) vig.unshift("Annonce incomplète : seuls le titre, l'entreprise et le lieu sont connus — collez le texte complet depuis la fiche pour fiabiliser le score.");
  else if (offer.rawMeta?.snippet) vig.push(`Description tronquée par la source (${offer.rawMeta.attribution ?? 'agrégateur'}) : ouvrez l'annonce pour la lire en entier.`);
  if (parts.capped) vig.push(`Score ${parts.capped}.`);
  return { why, vigilance: vig, intro: `Pourquoi cette offre correspond à ${first}` };
}
