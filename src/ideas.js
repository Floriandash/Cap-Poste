/**
 * Idées de tâches pour une liste générale, proposées par l'IA. Rien n'est enregistré ici : l'utilisateur coche ce qu'il garde
 * (routes-organisation.js). Seuls le titre de la liste et les intitulés de postes et de compétences du profil sont envoyés.
 */
import { z } from 'zod';
import { canUse } from './llm/util.js';
import { loadProfile } from './profile/build.js';
import { OrganisationError } from './organisation.js';

const Ideas = z.object({ ideas: z.array(z.string().min(3).max(160)).max(8) });

export async function generateIdeas(ctx, { listTitle, existing = [] }) {
  if (!canUse(ctx.llm, 'suggest')) throw new OrganisationError('Aucune IA disponible : connectez une IA dans Réglages › Intelligence artificielle, ou ajoutez vos tâches à la main.');
  const profile = loadProfile(ctx.db);
  const context = {
    liste: listTitle,
    deja_presentes: existing.slice(0, 40),
    postes: (profile?.experiences ?? []).slice(0, 5).map((e) => e.title).filter(Boolean),
    competences: (profile?.skills?.key ?? []).slice(0, 12),
  };
  let out;
  try {
    out = await ctx.llm.json({
      system: "Tu proposes des tâches concrètes et courtes (une action par ligne, à l'infinitif, en français, ton sobre et naturel) pour une liste de recherche d'emploi. Tu n'inventes aucun fait sur la personne : tu t'appuies seulement sur les postes et compétences fournis. Tu ne répètes pas les tâches déjà présentes. Tu proposes au plus 8 idées.",
      content: JSON.stringify(context),
      schema: Ideas,
      task: 'suggest',
    });
  } catch (e) {
    throw new OrganisationError(`L’IA n’a pas pu proposer d’idées : ${e.message}`);
  }
  const seen = new Set(existing.map((t) => t.toLowerCase()));
  return out.ideas.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t && !seen.has(t.toLowerCase()));
}
