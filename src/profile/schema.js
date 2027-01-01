import { z } from 'zod';

/** Schéma demandé à l'IA pour l'extraction du profil depuis les PDF. Tout texte doit être recopié du CV. */
export const AiProfileSchema = z.object({
  full_name: z.string(),
  headline: z.string().nullable(),
  summary: z.string().nullable().describe('Texte « à propos » recopié mot pour mot, sinon null'),
  experiences: z.array(
    z.object({
      employer: z.string(),
      title: z.string(),
      location: z.string().nullable(),
      start_year: z.number().int().nullable(),
      end_year: z.number().int().nullable(),
      bullets: z.array(z.string()).describe('Puces recopiées mot pour mot'),
    }),
  ),
  education: z.array(z.object({ degree: z.string(), start_year: z.number().int().nullable(), end_year: z.number().int().nullable(), details: z.string() })),
  key_skills: z.array(z.string()),
  tools: z.array(z.string()),
  languages: z.array(z.object({ name: z.string(), level: z.string().nullable() })),
  interests: z.array(z.string()),
});
